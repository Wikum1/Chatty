export type Theme = "light" | "dark" | "amoled";
export const defaultAccent = "#6650d8";

export function validAccent(color: unknown): color is string {
  return typeof color === "string" && /^#[\da-f]{6}$/i.test(color);
}

function rgb(hex: string) {
  return [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16));
}

function luminance(channels: number[]) {
  const [r, g, b] = channels.map((value) => {
    const component = value / 255;
    return component <= 0.04045 ? component / 12.92 : ((component + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ensureContrast(color: string, surface: string, ratio: number) {
  const source = rgb(color);
  const background = luminance(rgb(surface));
  const toward = background > 0.18 ? 0 : 255;
  for (let weight = 0; weight <= 100; weight++) {
    const candidate = source.map((value) => Math.round(value + (toward - value) * weight / 100));
    const value = luminance(candidate);
    const contrast = (Math.max(value, background) + 0.05) / (Math.min(value, background) + 0.05);
    if (contrast >= ratio || weight === 100) return "rgb(" + candidate.join(" ") + ")";
  }
  return color;
}

export function applyAppearance(theme: Theme, accent: string | null, lowData: boolean) {
  const root = document.documentElement;
  root.classList.toggle("dark", theme !== "light");
  root.dataset.appearance = theme;
  root.toggleAttribute("data-low-data", lowData);
  const style = root.style;
  const properties = ["--accent", "--focus", "--primary", "--primary-end", "--accent-bg"];
  if (!accent) {
    properties.forEach((property) => style.removeProperty(property));
    return;
  }
  const surface = theme === "light" ? "#e3e5f0" : theme === "dark" ? "#2b3450" : "#1c1c25";
  const accessibleText = ensureContrast(accent, surface, 5);
  style.setProperty("--accent", accessibleText);
  style.setProperty("--focus", accessibleText);
  style.setProperty("--primary", ensureContrast(accent, "#ffffff", 4.65));
  style.setProperty("--primary-end", ensureContrast(accent, "#ffffff", 5.2));
  style.setProperty("--accent-bg", "color-mix(in srgb, var(--accent) 14%, var(--surface))");
}
