// Responsive image URLs. Bundled /images files are served as they are unless the Netlify Image CDN is
// switched on (VITE_IMAGE_CDN=netlify), which then serves AVIF/WebP at a width per srcset entry.
// Uploaded images (/uploads/…, stored on the API server) and other URLs are always used as they are.
const IMAGE_CDN = import.meta.env.VITE_IMAGE_CDN;

export const WIDTHS = {
  card: [320, 480, 640, 800],
  hero: [640, 960, 1280, 1600],
  full: [480, 800, 1200, 1600],
  thumb: [96, 160],
};

const transformable = (url) => Boolean(url) && IMAGE_CDN === "netlify" && url.startsWith("/images/");

export function imageUrl(url, width) {
  if (!transformable(url)) return url;
  return `/.netlify/images?url=${encodeURIComponent(url)}${width ? `&w=${width}` : ""}`;
}

// Spread onto an <img>: {...responsiveImage(url, "card", "(min-width: 1024px) 25vw, 50vw")}
export function responsiveImage(url, preset = "full", sizes = "100vw") {
  if (!transformable(url)) return { src: url, decoding: "async" };
  const widths = WIDTHS[preset] ?? WIDTHS.full;
  return {
    src: imageUrl(url, widths[widths.length - 1]),
    srcSet: widths.map((w) => `${imageUrl(url, w)} ${w}w`).join(", "),
    sizes,
    decoding: "async",
  };
}
