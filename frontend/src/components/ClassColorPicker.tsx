import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";

interface HsvColor {
  h: number;
  s: number;
  v: number;
}

interface ClassColorPickerProps {
  className: string;
  color: string;
  left: number;
  top: number;
  onChange: (color: string) => void;
  onClose: () => void;
  onReset: () => void;
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function hexToHsv(hex: string): HsvColor {
  const value = hex.replace("#", "");
  const red = Number.parseInt(value.slice(0, 2), 16) / 255;
  const green = Number.parseInt(value.slice(2, 4), 16) / 255;
  const blue = Number.parseInt(value.slice(4, 6), 16) / 255;
  const maximum = Math.max(red, green, blue);
  const minimum = Math.min(red, green, blue);
  const delta = maximum - minimum;

  let hue = 0;
  if (delta > 0) {
    if (maximum === red) {
      hue = 60 * (((green - blue) / delta) % 6);
    } else if (maximum === green) {
      hue = 60 * ((blue - red) / delta + 2);
    } else {
      hue = 60 * ((red - green) / delta + 4);
    }
  }

  return {
    h: (hue + 360) % 360,
    s: maximum === 0 ? 0 : delta / maximum,
    v: maximum,
  };
}

function hsvToHex({ h, s, v }: HsvColor): string {
  const hue = ((h % 360) + 360) % 360;
  const chroma = v * s;
  const secondary = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
  const offset = v - chroma;
  const [red, green, blue] =
    hue < 60
      ? [chroma, secondary, 0]
      : hue < 120
        ? [secondary, chroma, 0]
        : hue < 180
          ? [0, chroma, secondary]
          : hue < 240
            ? [0, secondary, chroma]
            : hue < 300
              ? [secondary, 0, chroma]
              : [chroma, 0, secondary];

  const channel = (value: number) =>
    Math.round((value + offset) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${channel(red)}${channel(green)}${channel(blue)}`.toUpperCase();
}

export default function ClassColorPicker({
  className,
  color,
  left,
  top,
  onChange,
  onClose,
  onReset,
}: ClassColorPickerProps) {
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const [hexDraft, setHexDraft] = useState(color.toUpperCase());
  const hsv = useMemo(() => hexToHsv(color), [color]);

  useEffect(() => {
    setHexDraft(color.toUpperCase());
  }, [color]);

  useEffect(() => {
    const handlePointerDown = (event: globalThis.PointerEvent) => {
      if (
        event.target instanceof Node &&
        !pickerRef.current?.contains(event.target)
      ) {
        onClose();
      }
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  const chooseFromPointer = (
    event: PointerEvent<HTMLDivElement>,
  ): void => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const radius = Math.min(bounds.width, bounds.height) / 2;
    const deltaX = event.clientX - (bounds.left + bounds.width / 2);
    const deltaY = event.clientY - (bounds.top + bounds.height / 2);
    const saturation = clamp(Math.hypot(deltaX, deltaY) / radius, 0, 1);
    const hue =
      (Math.atan2(deltaY, deltaX) * 180) / Math.PI + 90 + 360;
    onChange(hsvToHex({ h: hue % 360, s: saturation, v: hsv.v }));
  };

  const handleWheelKey = (event: KeyboardEvent<HTMLDivElement>) => {
    let next = hsv;
    if (event.key === "ArrowLeft") {
      next = { ...hsv, h: hsv.h - 2 };
    } else if (event.key === "ArrowRight") {
      next = { ...hsv, h: hsv.h + 2 };
    } else if (event.key === "ArrowUp") {
      next = { ...hsv, s: clamp(hsv.s + 0.02, 0, 1) };
    } else if (event.key === "ArrowDown") {
      next = { ...hsv, s: clamp(hsv.s - 0.02, 0, 1) };
    } else {
      return;
    }
    event.preventDefault();
    onChange(hsvToHex(next));
  };

  const angle = ((hsv.h - 90) * Math.PI) / 180;
  const markerLeft = 50 + Math.cos(angle) * hsv.s * 50;
  const markerTop = 50 + Math.sin(angle) * hsv.s * 50;
  const brightColor = hsvToHex({ ...hsv, v: 1 });

  return (
    <div
      ref={pickerRef}
      className="class-color-picker"
      role="dialog"
      aria-label={`${className} 클래스 색상 선택`}
      style={{ left, top }}
    >
      <header>
        <strong>{className}</strong>
        <button type="button" aria-label="색상 선택 닫기" onClick={onClose}>
          ×
        </button>
      </header>

      <div
        className="class-color-wheel"
        role="slider"
        tabIndex={0}
        aria-label="색조와 채도"
        aria-valuemin={0}
        aria-valuemax={360}
        aria-valuenow={Math.round(hsv.h)}
        aria-valuetext={`색조 ${Math.round(hsv.h)}도, 채도 ${Math.round(
          hsv.s * 100,
        )}%`}
        onKeyDown={handleWheelKey}
        onPointerDown={(event) => {
          if (event.button !== 0) {
            return;
          }
          event.currentTarget.setPointerCapture(event.pointerId);
          chooseFromPointer(event);
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            chooseFromPointer(event);
          }
        }}
        onPointerUp={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
          }
        }}
      >
        <span
          className="class-color-wheel-spectrum"
          style={{ filter: `brightness(${hsv.v})` }}
        />
        <span
          className="class-color-wheel-marker"
          style={{ left: `${markerLeft}%`, top: `${markerTop}%` }}
        />
      </div>

      <label className="class-color-brightness">
        <span>밝기</span>
        <input
          type="range"
          min={0}
          max={100}
          value={Math.round(hsv.v * 100)}
          aria-label="색상 밝기"
          style={{
            background: `linear-gradient(90deg, #000000, ${brightColor})`,
          }}
          onChange={(event) =>
            onChange(
              hsvToHex({
                ...hsv,
                v: Number(event.target.value) / 100,
              }),
            )
          }
        />
      </label>

      <label className="class-color-hex">
        <span
          className="class-color-preview"
          style={{ background: color }}
        />
        <span>HEX</span>
        <input
          type="text"
          value={hexDraft}
          maxLength={7}
          spellCheck={false}
          aria-label="HEX 색상"
          onChange={(event) => {
            const next = event.target.value.toUpperCase();
            setHexDraft(next);
            if (HEX_COLOR.test(next)) {
              onChange(next);
            }
          }}
          onBlur={() => {
            if (!HEX_COLOR.test(hexDraft)) {
              setHexDraft(color.toUpperCase());
            }
          }}
        />
      </label>

      <footer>
        <button type="button" onClick={onReset}>
          기본색
        </button>
        <button type="button" onClick={onClose}>
          닫기
        </button>
      </footer>
    </div>
  );
}
