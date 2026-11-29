import { useEffect, useRef, useState, type UIEvent } from "react";

import { imageResourceUrl, type ImageRow } from "../api/client";

interface ThumbStripProps {
  total: number;
  items: Map<number, ImageRow>;
  currentIndex: number;
  onSelect: (index: number) => void;
  onRangeRequest: (from: number, to: number) => void;
}

const PITCH = 92;
const THUMB_SIZE = 84;
const OVERSCAN = 10;

export default function ThumbStrip({
  total,
  items,
  currentIndex,
  onSelect,
  onRangeRequest,
}: ThumbStripProps) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const userScrollAtRef = useRef(0);
  const [viewport, setViewport] = useState({ left: 0, width: 1 });

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) {
      return;
    }
    const measure = () =>
      setViewport({ left: scroller.scrollLeft, width: scroller.clientWidth });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, []);

  const firstVisible = Math.floor(viewport.left / PITCH);
  const visibleCount = Math.ceil(viewport.width / PITCH);
  const from = Math.max(0, firstVisible - OVERSCAN);
  const to = Math.min(total, firstVisible + visibleCount + OVERSCAN);

  useEffect(() => {
    if (to <= from) {
      return;
    }
    let hasMissing = false;
    for (let index = from; index < to; index += 1) {
      if (!items.has(index)) {
        hasMissing = true;
        break;
      }
    }
    if (hasMissing) {
      onRangeRequest(from, to);
    }
  }, [from, items, onRangeRequest, to]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (
      !scroller ||
      performance.now() - userScrollAtRef.current < 1000
    ) {
      return;
    }
    const target = currentIndex * PITCH - (scroller.clientWidth - PITCH) / 2;
    scroller.scrollTo({ left: Math.max(0, target), behavior: "smooth" });
  }, [currentIndex]);

  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    const scroller = event.currentTarget;
    setViewport({ left: scroller.scrollLeft, width: scroller.clientWidth });
  };

  const markUserScroll = () => {
    userScrollAtRef.current = performance.now();
  };

  const rendered = Array.from(
    { length: Math.max(0, to - from) },
    (_, offset) => from + offset,
  );

  return (
    <div
      ref={scrollerRef}
      className="thumb-strip"
      aria-label="이미지 썸네일"
      onScroll={onScroll}
      onWheelCapture={markUserScroll}
      onPointerDownCapture={markUserScroll}
    >
      <div className="thumb-strip-spacer" style={{ width: total * PITCH }}>
        {rendered.map((index) => {
          const item = items.get(index);
          return (
            <button
              key={index}
              className={`thumb-slot${index === currentIndex ? " is-current" : ""}`}
              style={{ left: index * PITCH, width: THUMB_SIZE }}
              type="button"
              aria-label={`${index + 1}번 이미지${item ? `, ${item.filename}` : ""}`}
              aria-current={index === currentIndex ? "true" : undefined}
              onClick={() => onSelect(index)}
            >
              {item ? (
                <>
                  <img
                    src={imageResourceUrl(item.id, "thumb")}
                    alt=""
                    draggable={false}
                  />
                  {item.is_modified ? (
                    <span className="thumb-modified" aria-label="수정됨" />
                  ) : null}
                  <span className="thumb-index">{index + 1}</span>
                </>
              ) : (
                <span className="thumb-placeholder">{index + 1}</span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
