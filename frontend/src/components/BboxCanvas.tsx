import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";

import type { Box, ClassRow } from "../api/client";
import ClassColorPicker from "./ClassColorPicker";
import {
  classColor,
  classDash,
  classLabel,
  loadClassColors,
  onColor,
  saveClassColors,
  type ClassColorOverrides,
} from "../utils/colors";

interface BboxCanvasProps {
  datasetId: number;
  imageUrl: string;
  imageWidth: number;
  imageHeight: number;
  boxes: Box[];
  classes: ClassRow[];
  exportDisabled: boolean;
  exportError: string | null;
  exportLabel: string;
  onChange: (next: Box[]) => void;
  onExport: () => void;
}

interface Point {
  x: number;
  y: number;
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface ColorPickerState {
  classId: number;
  left: number;
  top: number;
}

type HandleName = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
type InteractionMode = "pan" | "draw";

type DragState =
  | {
      kind: "new";
      start: Point;
      current: Point;
      startClient: Point;
    }
  | {
      kind: "move";
      boxId: number;
      originBox: Box;
      start: Point;
      startClient: Point;
      baseBoxes: Box[];
    }
  | {
      kind: "resize";
      boxId: number;
      handle: HandleName;
      originRect: Rect;
      originBox: Box;
      startClient: Point;
      baseBoxes: Box[];
    }
  | {
      kind: "pan";
      startClient: Point;
      originPan: Point;
    };

const STROKE = 3;
const STROKE_HOVER = 4;
const SHADOW_STROKE = 1;
const HANDLE_SIZE = 10;
const HANDLE_HIT = 14;
const MOVE_INSET_MAX = 7;
const HANDLE_TIER_8 = 40;
const HANDLE_TIER_4 = 20;
const MIN_DRAG_PX = 4;
const LABEL_HIDE_PX = 40;
const ZOOM_MAX = 32;
const ZOOM_STEP = 1.15;

const HANDLE_CURSOR: Record<HandleName, CSSProperties["cursor"]> = {
  nw: "nwse-resize",
  n: "ns-resize",
  ne: "nesw-resize",
  e: "ew-resize",
  se: "nwse-resize",
  s: "ns-resize",
  sw: "nesw-resize",
  w: "ew-resize",
};

const ALL_HANDLES: readonly HandleName[] = [
  "nw",
  "n",
  "ne",
  "e",
  "se",
  "s",
  "sw",
  "w",
];
const CORNER_HANDLES: readonly HandleName[] = ["nw", "ne", "se", "sw"];

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function rectForBox(box: Box, imageWidth: number, imageHeight: number): Rect {
  return {
    x: (box.cx - box.w / 2) * imageWidth,
    y: (box.cy - box.h / 2) * imageHeight,
    width: box.w * imageWidth,
    height: box.h * imageHeight,
  };
}

function pointInRect(point: Point, rect: Rect): boolean {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.width &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.height
  );
}

function handlePoint(rect: Rect, handle: HandleName): Point {
  const centerX = rect.x + rect.width / 2;
  const centerY = rect.y + rect.height / 2;
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;
  const positions: Record<HandleName, Point> = {
    nw: { x: rect.x, y: rect.y },
    n: { x: centerX, y: rect.y },
    ne: { x: right, y: rect.y },
    e: { x: right, y: centerY },
    se: { x: right, y: bottom },
    s: { x: centerX, y: bottom },
    sw: { x: rect.x, y: bottom },
    w: { x: rect.x, y: centerY },
  };
  return positions[handle];
}

function activeHandles(rect: Rect, zoom: number): readonly HandleName[] {
  const shortScreenSide = Math.min(rect.width, rect.height) * zoom;
  if (shortScreenSide >= HANDLE_TIER_8) {
    return ALL_HANDLES;
  }
  if (shortScreenSide >= HANDLE_TIER_4) {
    return CORNER_HANDLES;
  }
  return [];
}

function normalizedBox(
  id: number,
  classId: number,
  rect: Rect,
  imageWidth: number,
  imageHeight: number,
): Box {
  const x1 = clamp(Math.min(rect.x, rect.x + rect.width), 0, imageWidth);
  const y1 = clamp(Math.min(rect.y, rect.y + rect.height), 0, imageHeight);
  const x2 = clamp(Math.max(rect.x, rect.x + rect.width), 0, imageWidth);
  const y2 = clamp(Math.max(rect.y, rect.y + rect.height), 0, imageHeight);
  const minWidth = 1 / imageWidth;
  const minHeight = 1 / imageHeight;
  const width = clamp((x2 - x1) / imageWidth, minWidth, 1);
  const height = clamp((y2 - y1) / imageHeight, minHeight, 1);
  const centerX = clamp(
    (x1 + x2) / 2 / imageWidth,
    width / 2,
    1 - width / 2,
  );
  const centerY = clamp(
    (y1 + y2) / 2 / imageHeight,
    height / 2,
    1 - height / 2,
  );

  return {
    id,
    class_id: classId,
    cx: centerX,
    cy: centerY,
    w: width,
    h: height,
  };
}

function moveBox(
  box: Box,
  delta: Point,
  imageWidth: number,
  imageHeight: number,
): Box {
  const centerX = box.cx + delta.x / imageWidth;
  const centerY = box.cy + delta.y / imageHeight;
  return {
    ...box,
    cx: clamp(centerX, box.w / 2, 1 - box.w / 2),
    cy: clamp(centerY, box.h / 2, 1 - box.h / 2),
  };
}

function resizedRect(
  origin: Rect,
  handle: HandleName,
  point: Point,
): Rect {
  let left = origin.x;
  let right = origin.x + origin.width;
  let top = origin.y;
  let bottom = origin.y + origin.height;

  if (handle.includes("w")) {
    left = point.x;
  }
  if (handle.includes("e")) {
    right = point.x;
  }
  if (handle.includes("n")) {
    top = point.y;
  }
  if (handle.includes("s")) {
    bottom = point.y;
  }

  return {
    x: Math.min(left, right),
    y: Math.min(top, bottom),
    width: Math.abs(right - left),
    height: Math.abs(bottom - top),
  };
}

function editableTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

export default function BboxCanvas({
  datasetId,
  imageUrl,
  imageWidth,
  imageHeight,
  boxes,
  classes,
  exportDisabled,
  exportError,
  exportLabel,
  onChange,
  onExport,
}: BboxCanvasProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasTransformRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const nextLocalId = useRef(-1);
  const fitMode = useRef(true);
  const [viewport, setViewport] = useState({ width: 1, height: 1 });
  const [fitScale, setFitScale] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [hoveredId, setHoveredId] = useState<number | null>(null);
  const [activeClassId, setActiveClassId] = useState(
    classes[0]?.class_id ?? boxes[0]?.class_id ?? 0,
  );
  const [draftBoxes, setDraftBoxes] = useState<Box[] | null>(null);
  const [newPreview, setNewPreview] = useState<Rect | null>(null);
  const [spaceDown, setSpaceDown] = useState(false);
  const [interactionMode, setInteractionMode] =
    useState<InteractionMode>("pan");
  const [cursor, setCursor] = useState<CSSProperties["cursor"]>("grab");
  const [contextMenu, setContextMenu] = useState<Point | null>(null);
  const [colorPicker, setColorPicker] =
    useState<ColorPickerState | null>(null);
  const [classColors, setClassColors] = useState<ClassColorOverrides>(() =>
    loadClassColors(datasetId),
  );

  const visibleBoxes = draftBoxes ?? boxes;
  const selectedBox = visibleBoxes.find((box) => box.id === selectedId);

  const availableClasses = useMemo(() => {
    if (classes.length > 0) {
      return [...classes].sort((left, right) => left.class_id - right.class_id);
    }
    const ids = [...new Set(boxes.map((box) => box.class_id))].sort(
      (left, right) => left - right,
    );
    return (ids.length > 0 ? ids : [0]).map((classId) => ({
      class_id: classId,
      name: String(classId),
    }));
  }, [boxes, classes]);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) {
      return;
    }

    const measure = () => {
      const bounds = stage.getBoundingClientRect();
      const width = Math.max(1, bounds.width);
      const height = Math.max(1, bounds.height);
      const nextFit = Math.min(width / imageWidth, height / imageHeight);
      setViewport({ width, height });
      setFitScale(nextFit);
      if (fitMode.current) {
        setZoom(nextFit);
        setPan({ x: 0, y: 0 });
      }
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [imageHeight, imageWidth]);

  useEffect(() => {
    fitMode.current = true;
    setSelectedId(null);
    setHoveredId(null);
    setDraftBoxes(null);
    setNewPreview(null);
    setContextMenu(null);
    setColorPicker(null);
    setInteractionMode("pan");
    setCursor("grab");
    window.requestAnimationFrame(() => {
      setZoom(fitScale);
      setPan({ x: 0, y: 0 });
    });
  }, [imageHeight, imageUrl, imageWidth]);

  useEffect(() => {
    if (selectedId !== null && !boxes.some((box) => box.id === selectedId)) {
      setSelectedId(null);
    }
  }, [boxes, selectedId]);

  useEffect(() => {
    if (!availableClasses.some((cls) => cls.class_id === activeClassId)) {
      setActiveClassId(availableClasses[0]?.class_id ?? 0);
    }
  }, [activeClassId, availableClasses]);

  useEffect(() => {
    setClassColors(loadClassColors(datasetId));
  }, [datasetId]);

  const baseOffset = useCallback(
    (scale: number): Point => ({
      x: (viewport.width - imageWidth * scale) / 2,
      y: (viewport.height - imageHeight * scale) / 2,
    }),
    [imageHeight, imageWidth, viewport.height, viewport.width],
  );

  const colorForClass = (classId: number): string =>
    classColors[classId] ?? classColor(classId);

  const updateClassColor = (classId: number, color: string) => {
    setClassColors((previous) => {
      const next = { ...previous, [classId]: color };
      saveClassColors(datasetId, next);
      return next;
    });
  };

  const resetClassColor = (classId: number) => {
    setClassColors((previous) => {
      const next = { ...previous };
      delete next[classId];
      saveClassColors(datasetId, next);
      return next;
    });
  };

  const eventToImage = (clientX: number, clientY: number): Point => {
    const bounds = canvasTransformRef.current?.getBoundingClientRect();
    if (!bounds) {
      return { x: 0, y: 0 };
    }
    return {
      x: clamp((clientX - bounds.left) / zoom, 0, imageWidth),
      y: clamp((clientY - bounds.top) / zoom, 0, imageHeight),
    };
  };

  const selectedHandleAt = (point: Point): HandleName | null => {
    if (!selectedBox) {
      return null;
    }
    const rect = rectForBox(selectedBox, imageWidth, imageHeight);
    const hitHalf = HANDLE_HIT / 2 / zoom;
    for (const handle of activeHandles(rect, zoom)) {
      const anchor = handlePoint(rect, handle);
      if (
        Math.abs(point.x - anchor.x) <= hitHalf &&
        Math.abs(point.y - anchor.y) <= hitHalf
      ) {
        return handle;
      }
    }
    return null;
  };

  const movementCandidateAt = (point: Point): Box | null => {
    const candidates = visibleBoxes
      .map((box, index) => {
        const rect = rectForBox(box, imageWidth, imageHeight);
        const insetX = Math.min(
          MOVE_INSET_MAX / zoom,
          rect.width * 0.3,
        );
        const insetY = Math.min(
          MOVE_INSET_MAX / zoom,
          rect.height * 0.3,
        );
        const core = {
          x: rect.x + insetX,
          y: rect.y + insetY,
          width: Math.max(0, rect.width - insetX * 2),
          height: Math.max(0, rect.height - insetY * 2),
        };
        return {
          box,
          index,
          area: rect.width * rect.height * zoom * zoom,
          matches: pointInRect(point, core),
        };
      })
      .filter((candidate) => candidate.matches)
      .sort(
        (left, right) =>
          left.area - right.area || right.index - left.index,
      );
    return candidates[0]?.box ?? null;
  };

  const containingCandidateAt = (point: Point): Box | null => {
    return (
      visibleBoxes
        .map((box, index) => {
          const rect = rectForBox(box, imageWidth, imageHeight);
          return {
            box,
            index,
            area: rect.width * rect.height,
            matches: pointInRect(point, rect),
          };
        })
        .filter((candidate) => candidate.matches)
        .sort(
          (left, right) =>
            left.area - right.area || right.index - left.index,
        )[0]?.box ?? null
    );
  };

  const replaceBox = (source: Box[], replacement: Box): Box[] =>
    source.map((box) => (box.id === replacement.id ? replacement : box));

  const changeClass = (classId: number) => {
    setActiveClassId(classId);
    if (selectedId === null) {
      return;
    }
    const next = boxes.map((box) =>
      box.id === selectedId ? { ...box, class_id: classId } : box,
    );
    onChange(next);
  };

  const resetFit = () => {
    fitMode.current = true;
    setZoom(fitScale);
    setPan({ x: 0, y: 0 });
  };

  const resetHundredPercent = () => {
    fitMode.current = false;
    setZoom(clamp(1, fitScale * 0.5, ZOOM_MAX));
    setPan({ x: 0, y: 0 });
  };

  const cancelDrag = () => {
    dragRef.current = null;
    setDraftBoxes(null);
    setNewPreview(null);
    setCursor(
      spaceDown || interactionMode === "pan" ? "grab" : "crosshair",
    );
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (editableTarget(event.target)) {
      return;
    }

    if (event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      setSpaceDown(true);
      setCursor("grab");
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (dragRef.current) {
        cancelDrag();
      }
      setInteractionMode("pan");
      setCursor("grab");
      setSelectedId(null);
      setContextMenu(null);
      return;
    }

    if (
      (event.key === "Delete" || event.key === "Backspace") &&
      selectedId !== null
    ) {
      event.preventDefault();
      event.stopPropagation();
      onChange(boxes.filter((box) => box.id !== selectedId));
      setSelectedId(null);
      return;
    }

    if (event.key === "Tab" && boxes.length > 0) {
      event.preventDefault();
      event.stopPropagation();
      const current = boxes.findIndex((box) => box.id === selectedId);
      const direction = event.shiftKey ? -1 : 1;
      const nextIndex =
        (current + direction + boxes.length) % boxes.length;
      setSelectedId(boxes[nextIndex].id);
      return;
    }

    if (/^[0-9]$/.test(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      changeClass(Number(event.key));
      return;
    }

    if ((event.key === "[" || event.key === "]") && !event.ctrlKey) {
      event.preventDefault();
      event.stopPropagation();
      const delta = event.key === "[" ? -1 : 1;
      const currentClass =
        selectedBox?.class_id ?? activeClassId;
      changeClass(Math.max(0, currentClass + delta));
      return;
    }

    if (event.key.toLowerCase() === "f") {
      event.preventDefault();
      event.stopPropagation();
      resetFit();
      return;
    }

    if (event.key.toLowerCase() === "z" && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      event.stopPropagation();
      resetHundredPercent();
    }
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.button !== 1) {
      return;
    }
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    setContextMenu(null);

    const client = { x: event.clientX, y: event.clientY };
    if (event.button === 1 || spaceDown) {
      event.preventDefault();
      dragRef.current = {
        kind: "pan",
        startClient: client,
        originPan: pan,
      };
      fitMode.current = false;
      setCursor("grabbing");
      return;
    }

    const point = eventToImage(event.clientX, event.clientY);
    const handle = selectedHandleAt(point);
    if (handle && selectedBox) {
      dragRef.current = {
        kind: "resize",
        boxId: selectedBox.id,
        handle,
        originRect: rectForBox(selectedBox, imageWidth, imageHeight),
        originBox: selectedBox,
        startClient: client,
        baseBoxes: boxes,
      };
      setCursor(HANDLE_CURSOR[handle]);
      return;
    }

    const candidate = movementCandidateAt(point);
    if (candidate) {
      setSelectedId(candidate.id);
      setActiveClassId(candidate.class_id);
      dragRef.current = {
        kind: "move",
        boxId: candidate.id,
        originBox: candidate,
        start: point,
        startClient: client,
        baseBoxes: boxes,
      };
      setCursor("move");
      return;
    }

    setSelectedId(null);
    if (interactionMode === "pan") {
      dragRef.current = {
        kind: "pan",
        startClient: client,
        originPan: pan,
      };
      fitMode.current = false;
      setCursor("grabbing");
      return;
    }

    dragRef.current = {
      kind: "new",
      start: point,
      current: point,
      startClient: client,
    };
    setNewPreview({ x: point.x, y: point.y, width: 0, height: 0 });
    setCursor("crosshair");
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) {
      const point = eventToImage(event.clientX, event.clientY);
      const handle = selectedHandleAt(point);
      if (handle) {
        setCursor(HANDLE_CURSOR[handle]);
        return;
      }
      const candidate = movementCandidateAt(point);
      setHoveredId(candidate?.id ?? null);
      setCursor(
        spaceDown
          ? "grab"
          : candidate
            ? "move"
            : interactionMode === "draw"
              ? "crosshair"
              : "grab",
      );
      return;
    }

    if (drag.kind === "pan") {
      setPan({
        x: drag.originPan.x + event.clientX - drag.startClient.x,
        y: drag.originPan.y + event.clientY - drag.startClient.y,
      });
      return;
    }

    const point = eventToImage(event.clientX, event.clientY);
    if (drag.kind === "new") {
      drag.current = point;
      setNewPreview({
        x: Math.min(drag.start.x, point.x),
        y: Math.min(drag.start.y, point.y),
        width: Math.abs(point.x - drag.start.x),
        height: Math.abs(point.y - drag.start.y),
      });
      return;
    }

    if (drag.kind === "move") {
      const moved = moveBox(
        drag.originBox,
        { x: point.x - drag.start.x, y: point.y - drag.start.y },
        imageWidth,
        imageHeight,
      );
      setDraftBoxes(replaceBox(drag.baseBoxes, moved));
      return;
    }

    const rect = resizedRect(drag.originRect, drag.handle, point);
    const resized = normalizedBox(
      drag.originBox.id,
      drag.originBox.class_id,
      rect,
      imageWidth,
      imageHeight,
    );
    setDraftBoxes(replaceBox(drag.baseBoxes, resized));
  };

  const finishPointer = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) {
      return;
    }
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    if (drag.kind === "pan") {
      setCursor(
        spaceDown || interactionMode === "pan" ? "grab" : "crosshair",
      );
      return;
    }

    const movedDistance = Math.hypot(
      event.clientX - drag.startClient.x,
      event.clientY - drag.startClient.y,
    );

    if (drag.kind === "new") {
      const preview = newPreview;
      setNewPreview(null);
      if (
        preview &&
        preview.width * zoom >= MIN_DRAG_PX &&
        preview.height * zoom >= MIN_DRAG_PX
      ) {
        const created = normalizedBox(
          nextLocalId.current--,
          activeClassId,
          preview,
          imageWidth,
          imageHeight,
        );
        onChange([...boxes, created]);
        setSelectedId(created.id);
      }
      return;
    }

    if (movedDistance >= 3 && draftBoxes) {
      onChange(draftBoxes);
    }
    setDraftBoxes(null);
    setCursor(
      drag.kind === "move"
        ? "move"
        : interactionMode === "draw"
          ? "crosshair"
          : "grab",
    );
  };

  const handleWheel = useCallback(
    (event: globalThis.WheelEvent) => {
      if (!event.ctrlKey) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();

      const stageBounds = stageRef.current?.getBoundingClientRect();
      if (!stageBounds) {
        return;
      }

      const minimum = fitScale * 0.5;
      const factor = event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP;
      const nextZoom = clamp(zoom * factor, minimum, ZOOM_MAX);
      if (nextZoom === zoom) {
        return;
      }

      const stagePoint = {
        x: event.clientX - stageBounds.left,
        y: event.clientY - stageBounds.top,
      };
      const oldBase = baseOffset(zoom);
      const imagePoint = {
        x: (stagePoint.x - oldBase.x - pan.x) / zoom,
        y: (stagePoint.y - oldBase.y - pan.y) / zoom,
      };
      const nextBase = baseOffset(nextZoom);

      fitMode.current = false;
      setZoom(nextZoom);
      setPan({
        x: stagePoint.x - nextBase.x - imagePoint.x * nextZoom,
        y: stagePoint.y - nextBase.y - imagePoint.y * nextZoom,
      });
    },
    [baseOffset, fitScale, pan.x, pan.y, zoom],
  );

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) {
      return;
    }
    stage.addEventListener("wheel", handleWheel, { passive: false });
    return () => stage.removeEventListener("wheel", handleWheel);
  }, [handleWheel]);

  const transformOffset = baseOffset(zoom);
  const selectedRect = selectedBox
    ? rectForBox(selectedBox, imageWidth, imageHeight)
    : null;
  const showResizeHint =
    selectedRect !== null &&
    Math.min(selectedRect.width, selectedRect.height) * zoom < HANDLE_TIER_4;

  return (
    <div className="bbox-shell">
      <div
        ref={stageRef}
        className="bbox-stage"
        tabIndex={0}
        style={{ cursor }}
        onKeyDown={handleKeyDown}
        onKeyUp={(event) => {
          if (event.key === " ") {
            event.preventDefault();
            event.stopPropagation();
            setSpaceDown(false);
            setCursor(interactionMode === "draw" ? "crosshair" : "grab");
          }
        }}
        onBlur={() => {
          setSpaceDown(false);
          if (!dragRef.current) {
            setCursor(interactionMode === "draw" ? "crosshair" : "grab");
          }
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishPointer}
        onPointerCancel={() => cancelDrag()}
        onContextMenu={(event) => {
          event.preventDefault();
          const point = eventToImage(event.clientX, event.clientY);
          const candidate = containingCandidateAt(point);
          if (!candidate || !stageRef.current) {
            setContextMenu(null);
            return;
          }
          const stageBounds = stageRef.current.getBoundingClientRect();
          setSelectedId(candidate.id);
          setActiveClassId(candidate.class_id);
          setContextMenu({
            x: event.clientX - stageBounds.left,
            y: event.clientY - stageBounds.top,
          });
        }}
      >
        <div
          ref={canvasTransformRef}
          className="canvas-transform"
          style={{
            width: imageWidth,
            height: imageHeight,
            transform: `translate(${transformOffset.x + pan.x}px, ${
              transformOffset.y + pan.y
            }px) scale(${zoom})`,
          }}
        >
          <img
            src={imageUrl}
            width={imageWidth}
            height={imageHeight}
            alt="검수 대상"
            draggable={false}
          />
          <svg
            width={imageWidth}
            height={imageHeight}
            viewBox={`0 0 ${imageWidth} ${imageHeight}`}
            aria-label="바운딩 박스 편집 오버레이"
          >
            {visibleBoxes.map((box) => {
              const rect = rectForBox(box, imageWidth, imageHeight);
              const color = colorForClass(box.class_id);
              const dash = classDash(box.class_id);
              const selected = box.id === selectedId;
              const hovered = box.id === hoveredId;
              const labelText = classLabel(
                availableClasses.find(
                  (cls) => cls.class_id === box.class_id,
                ),
                box.class_id,
                availableClasses.length > 20,
              );
              const labelWidth = Math.max(32, labelText.length * 6.4 + 8);
              const labelX = clamp(
                rect.x,
                0,
                Math.max(0, imageWidth - labelWidth / zoom),
              );
              const labelAbove = rect.y * zoom >= 18;
              const labelVisible =
                rect.width * zoom >= LABEL_HIDE_PX || selected || hovered;
              const handles = selected ? activeHandles(rect, zoom) : [];

              return (
                <g key={box.id}>
                  <rect
                    x={rect.x}
                    y={rect.y}
                    width={rect.width}
                    height={rect.height}
                    fill="none"
                    stroke="rgba(0,0,0,.55)"
                    strokeWidth={
                      (hovered ? STROKE_HOVER : STROKE) +
                      SHADOW_STROKE * 2
                    }
                    vectorEffect="non-scaling-stroke"
                  />
                  <rect
                    x={rect.x}
                    y={rect.y}
                    width={rect.width}
                    height={rect.height}
                    fill="none"
                    stroke={color}
                    strokeDasharray={dash.length > 0 ? dash.join(" ") : undefined}
                    strokeWidth={hovered ? STROKE_HOVER : STROKE}
                    vectorEffect="non-scaling-stroke"
                  />
                  {selected && (
                    <rect
                      x={rect.x - 2 / zoom}
                      y={rect.y - 2 / zoom}
                      width={rect.width + 4 / zoom}
                      height={rect.height + 4 / zoom}
                      fill="none"
                      stroke="#ffffff"
                      strokeWidth={1}
                      vectorEffect="non-scaling-stroke"
                    />
                  )}
                  {labelVisible && (
                    <g
                      transform={`translate(${labelX} ${rect.y}) scale(${
                        1 / zoom
                      })`}
                    >
                      <rect
                        x={0}
                        y={labelAbove ? -16 : 0}
                        width={labelWidth}
                        height={16}
                        rx={2}
                        fill={color}
                      />
                      <text
                        x={4}
                        y={labelAbove ? -4 : 12}
                        fill={onColor(color)}
                        fontSize={11}
                      >
                        {labelText}
                      </text>
                    </g>
                  )}
                  {handles.map((handle) => {
                    const anchor = handlePoint(rect, handle);
                    return (
                      <g
                        key={handle}
                        transform={`translate(${anchor.x} ${anchor.y}) scale(${
                          1 / zoom
                        })`}
                      >
                        <rect
                          x={-HANDLE_SIZE / 2}
                          y={-HANDLE_SIZE / 2}
                          width={HANDLE_SIZE}
                          height={HANDLE_SIZE}
                          fill="#ffffff"
                          stroke="#1a1a1c"
                          strokeWidth={1.5}
                        />
                      </g>
                    );
                  })}
                </g>
              );
            })}
            {newPreview && (
              <rect
                x={newPreview.x}
                y={newPreview.y}
                width={newPreview.width}
                height={newPreview.height}
                fill="none"
                stroke={colorForClass(activeClassId)}
                strokeDasharray="5 4"
                strokeWidth={STROKE}
                vectorEffect="non-scaling-stroke"
              />
            )}
          </svg>
        </div>

        {showResizeHint && (
          <div className="resize-hint">
            확대하면 크기 조절 (Ctrl + 휠)
          </div>
        )}

        {contextMenu && (
          <div
            className="bbox-context-menu"
            style={{ left: contextMenu.x, top: contextMenu.y }}
            onPointerDown={(event) => event.stopPropagation()}
          >
            {availableClasses.map((cls) => (
              <button
                key={cls.class_id}
                type="button"
                onClick={() => {
                  changeClass(cls.class_id);
                  setContextMenu(null);
                }}
              >
                <span style={{ background: colorForClass(cls.class_id) }} />
                {classLabel(
                  cls,
                  cls.class_id,
                  availableClasses.length > 20,
                )}
              </button>
            ))}
          </div>
        )}
      </div>

      <aside className="class-panel">
        <header>
          <button
            className="bbox-create-toggle"
            type="button"
            aria-pressed={interactionMode === "draw"}
            onClick={() => {
              const nextMode =
                interactionMode === "draw" ? "pan" : "draw";
              setInteractionMode(nextMode);
              setSelectedId(null);
              setContextMenu(null);
              setCursor(nextMode === "draw" ? "crosshair" : "grab");
              stageRef.current?.focus();
            }}
          >
            + 박스 생성
          </button>
          <button
            className="bbox-reset-view"
            type="button"
            title="맞춤 배율과 중앙 위치로 복원 (F)"
            onClick={() => {
              resetFit();
              stageRef.current?.focus();
            }}
          >
            화면 초기화
          </button>
          <button
            className={`bbox-export${exportError ? " text-danger" : ""}`}
            type="button"
            disabled={exportDisabled}
            title={exportError ?? "현재 데이터셋을 YOLO ZIP으로 내보내기"}
            onClick={onExport}
          >
            {exportLabel}
          </button>
          {exportError ? (
            <span className="bbox-export-error" role="alert">
              {exportError}
            </span>
          ) : null}
          <span>
            {interactionMode === "draw"
              ? "빈 영역 드래그: 생성 · Esc 종료"
              : selectedId === null
                ? "빈 영역 드래그: 이동"
                : "선택 박스: 클래스 변경"}
          </span>
        </header>
        <div className="class-list">
          {availableClasses.map((cls) => {
            const count = visibleBoxes.filter(
              (box) => box.class_id === cls.class_id,
            ).length;
            const dash = classDash(cls.class_id);
            const active =
              selectedBox?.class_id === cls.class_id ||
              (selectedId === null && activeClassId === cls.class_id);
            return (
              <div
                key={cls.class_id}
                className={`class-row${active ? " class-row-active" : ""}`}
              >
                <button
                  className="class-color-control"
                  type="button"
                  aria-label={`${cls.name} 클래스 색상 선택`}
                  aria-expanded={colorPicker?.classId === cls.class_id}
                  title="클릭: 색상 변경 · 우클릭: 기본색 복원"
                  onContextMenu={(event) => {
                    event.preventDefault();
                    resetClassColor(cls.class_id);
                  }}
                  onClick={(event) => {
                    const bounds = event.currentTarget.getBoundingClientRect();
                    const pickerWidth = 244;
                    const pickerHeight = 354;
                    setColorPicker({
                      classId: cls.class_id,
                      left: Math.max(8, bounds.left - pickerWidth - 8),
                      top: clamp(
                        bounds.top - 96,
                        8,
                        window.innerHeight - pickerHeight - 8,
                      ),
                    });
                  }}
                >
                  <span
                    className="class-swatch"
                    style={{
                      background: colorForClass(cls.class_id),
                      borderStyle: dash.length > 0 ? "dashed" : "solid",
                    }}
                  />
                </button>
                <button
                  className="class-row-select"
                  type="button"
                  onClick={() => changeClass(cls.class_id)}
                >
                  <span className="class-id">{cls.class_id}</span>
                  <span className="class-name">{cls.name}</span>
                  <span className="class-count">{count}</span>
                </button>
              </div>
            );
          })}
        </div>
      </aside>
      {colorPicker && (
        <ClassColorPicker
          className={
            availableClasses.find(
              (cls) => cls.class_id === colorPicker.classId,
            )?.name ?? String(colorPicker.classId)
          }
          color={colorForClass(colorPicker.classId)}
          left={colorPicker.left}
          top={colorPicker.top}
          onChange={(color) =>
            updateClassColor(colorPicker.classId, color)
          }
          onClose={() => setColorPicker(null)}
          onReset={() => resetClassColor(colorPicker.classId)}
        />
      )}
    </div>
  );
}
