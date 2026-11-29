import type { ClassRow } from "../api/client";

export type ClassColorOverrides = Record<number, string>;

export const ULTRALYTICS_PALETTE: readonly string[] = [
  "#FF3838",
  "#FF9D97",
  "#FF701F",
  "#FFB21D",
  "#CFD231",
  "#48F90A",
  "#92CC17",
  "#3DDB86",
  "#1A9334",
  "#00D4BB",
  "#2C99A8",
  "#00C2FF",
  "#344593",
  "#6473FF",
  "#0018EC",
  "#8438FF",
  "#520085",
  "#CB38FF",
  "#FF95C8",
  "#FF37C7",
];

const DASH_PATTERNS: readonly (readonly number[])[] = [
  [],
  [6, 4],
  [2, 3],
  [8, 3, 2, 3],
];
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const CLASS_ID = /^\d+$/;

function classColorsKey(datasetId: number): string {
  return `dataset-viewer:classColors:${datasetId}`;
}

export function classColor(classId: number): string {
  const index =
    ((classId % ULTRALYTICS_PALETTE.length) +
      ULTRALYTICS_PALETTE.length) %
    ULTRALYTICS_PALETTE.length;
  return ULTRALYTICS_PALETTE[index];
}

export function loadClassColors(datasetId: number): ClassColorOverrides {
  try {
    const raw = window.localStorage.getItem(classColorsKey(datasetId));
    if (!raw) {
      return {};
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    return Object.fromEntries(
      Object.entries(parsed).filter(
        ([classId, color]) =>
          CLASS_ID.test(classId) &&
          typeof color === "string" &&
          HEX_COLOR.test(color),
      ),
    ) as ClassColorOverrides;
  } catch {
    return {};
  }
}

export function saveClassColors(
  datasetId: number,
  colors: ClassColorOverrides,
): void {
  try {
    const key = classColorsKey(datasetId);
    if (Object.keys(colors).length === 0) {
      window.localStorage.removeItem(key);
      return;
    }
    window.localStorage.setItem(key, JSON.stringify(colors));
  } catch {
    // Display colors still work for this session when storage is unavailable.
  }
}

export function classDash(classId: number): number[] {
  const bucket = Math.floor(classId / ULTRALYTICS_PALETTE.length);
  const patternIndex =
    ((bucket % DASH_PATTERNS.length) + DASH_PATTERNS.length) %
    DASH_PATTERNS.length;
  return [...DASH_PATTERNS[patternIndex]];
}

function linearize(channel: number): number {
  const srgb = channel / 255;
  return srgb <= 0.03928
    ? srgb / 12.92
    : ((srgb + 0.055) / 1.055) ** 2.4;
}

export function onColor(hex: string): "#000000" | "#ffffff" {
  const normalized = hex.replace(/^#/, "");
  const value =
    normalized.length === 3
      ? normalized
          .split("")
          .map((character) => character.repeat(2))
          .join("")
      : normalized;
  const red = Number.parseInt(value.slice(0, 2), 16);
  const green = Number.parseInt(value.slice(2, 4), 16);
  const blue = Number.parseInt(value.slice(4, 6), 16);

  if ([red, green, blue].some((channel) => Number.isNaN(channel))) {
    return "#000000";
  }

  const luminance =
    0.2126 * linearize(red) +
    0.7152 * linearize(green) +
    0.0722 * linearize(blue);
  const contrastWhite = 1.05 / (luminance + 0.05);
  const contrastBlack = (luminance + 0.05) / 0.05;
  return contrastBlack >= contrastWhite ? "#000000" : "#ffffff";
}

export function classLabel(
  cls: ClassRow | undefined,
  classId: number,
  showId: boolean,
): string {
  const name = cls?.name ?? String(classId);
  return showId ? `${name} #${classId}` : name;
}
