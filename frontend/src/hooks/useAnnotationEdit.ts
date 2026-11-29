import { useCallback, useEffect, useRef, useState } from "react";

import type { Box } from "../api/client";

export type AnnotationSaveState = "idle" | "saving" | "saved" | "error";

export interface UseAnnotationEdit {
  boxes: Box[];
  applyChange: (next: Box[]) => void;
  undo: () => void;
  undoDepth: number;
  saveState: AnnotationSaveState;
  retry: () => void;
  flush: () => Promise<boolean>;
  reset: (boxes: Box[]) => void;
}

const UNDO_LIMIT = 50;

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}

export function useAnnotationEdit(
  initialBoxes: Box[],
  save: (boxes: Box[]) => Promise<void>,
): UseAnnotationEdit {
  const [boxes, setBoxes] = useState(initialBoxes);
  const [undoStack, setUndoStack] = useState<Box[][]>([]);
  const [saveState, setSaveState] =
    useState<AnnotationSaveState>("idle");
  const boxesRef = useRef(initialBoxes);
  const saveRef = useRef(save);
  const generationRef = useRef(0);
  const pendingRef = useRef(false);
  const inFlightRef = useRef<Promise<boolean> | null>(null);

  useEffect(() => {
    saveRef.current = save;
  }, [save]);

  const flush = useCallback(async (): Promise<boolean> => {
    if (inFlightRef.current) {
      const succeeded = await inFlightRef.current;
      if (!succeeded) {
        return false;
      }
    }
    if (!pendingRef.current) {
      return true;
    }

    pendingRef.current = false;
    const generation = generationRef.current;
    const payload = boxesRef.current;
    setSaveState("saving");
    const operation = (async () => {
      try {
        await saveRef.current(payload);
        if (generation === generationRef.current) {
          setSaveState("saved");
        }
        return true;
      } catch {
        if (generation === generationRef.current) {
          pendingRef.current = true;
          setSaveState("error");
        }
        return false;
      }
    })();
    inFlightRef.current = operation;
    const succeeded = await operation;
    if (inFlightRef.current === operation) {
      inFlightRef.current = null;
    }
    if (!succeeded) {
      return false;
    }
    if (pendingRef.current) {
      return flush();
    }
    return true;
  }, []);

  const scheduleSave = useCallback(() => {
    pendingRef.current = true;
    setSaveState("saving");
    void flush();
  }, [flush]);

  const applyChange = useCallback(
    (next: Box[]) => {
      const previous = boxesRef.current;
      setUndoStack((stack) => [...stack, previous].slice(-UNDO_LIMIT));
      boxesRef.current = next;
      setBoxes(next);
      scheduleSave();
    },
    [scheduleSave],
  );

  const undo = useCallback(() => {
    setUndoStack((stack) => {
      const previous = stack.at(-1);
      if (!previous) {
        return stack;
      }
      boxesRef.current = previous;
      setBoxes(previous);
      scheduleSave();
      return stack.slice(0, -1);
    });
  }, [scheduleSave]);

  const reset = useCallback(
    (next: Box[]) => {
      generationRef.current += 1;
      boxesRef.current = next;
      setBoxes(next);
      setUndoStack([]);
      setSaveState("idle");
      pendingRef.current = false;
    },
    [],
  );

  const retry = useCallback(() => {
    pendingRef.current = true;
    void flush();
  }, [flush]);

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === "z" &&
        !event.shiftKey &&
        !isTypingTarget(event.target)
      ) {
        event.preventDefault();
        undo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [undo]);

  return {
    boxes,
    applyChange,
    undo,
    undoDepth: undoStack.length,
    saveState,
    retry,
    flush,
    reset,
  };
}
