// Turns a stored User-Agent into a device and a browser category for reports.
// Only the category leaves these functions, never the User-Agent itself.
// shortcut: major browsers only, switch to a parsing library if "Other" becomes a large share

export type Device = "Desktop" | "Mobile" | "Tablet" | "Other";
export type Browser = "Chrome" | "Safari" | "Firefox" | "Edge" | "Opera" | "Samsung Internet" | "Other";

// The first match wins, so the order matters: Edge, Opera and Samsung Internet
// also say "Chrome" or "Safari", and Chrome also says "Safari". On iPhones,
// Chrome calls itself CriOS and Firefox calls itself FxiOS.
const BROWSERS: readonly [Browser, RegExp][] = [
  ["Edge", /Edg(?:e|A|iOS)?\//],
  ["Opera", /(?:OPR|OPT|OPiOS)\/|Opera/],
  ["Samsung Internet", /SamsungBrowser\//],
  ["Firefox", /(?:Firefox|FxiOS)\//],
  ["Chrome", /(?:Chrome|CriOS)\//],
  ["Safari", /Version\/.*Safari\//],
];

export function browserOf(userAgent: string | null): Browser {
  if (!userAgent) return "Other";
  return BROWSERS.find(([, pattern]) => pattern.test(userAgent))?.[0] ?? "Other";
}

// Known limits: a current iPad looks like a Mac, and Brave looks like Chrome.
export function deviceOf(userAgent: string | null): Device {
  if (!userAgent) return "Other";
  const isMobile = /Mobi|iPhone|iPod/i.test(userAgent);
  // Android phones say "Mobile"; Android tablets leave it out.
  if (/iPad|Tablet/i.test(userAgent) || (/Android/i.test(userAgent) && !isMobile)) return "Tablet";
  if (isMobile) return "Mobile";
  return /Windows|Macintosh|X11|CrOS/i.test(userAgent) ? "Desktop" : "Other";
}
