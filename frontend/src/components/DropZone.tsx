import { useRef, useState, type DragEvent } from "react";

export interface CollectedFile {
  relPath: string;
  file: File;
  kind: "image" | "label" | "classfile" | "zip" | "other";
}

interface DropZoneProps {
  onCollect: (files: CollectedFile[]) => void;
  disabled?: boolean;
}

interface FileSystemEntryLike {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath: string;
  file?: (callback: (file: File) => void) => void;
  createReader?: () => {
    readEntries: (callback: (entries: FileSystemEntryLike[]) => void) => void;
  };
}

const ALLOWED_IMAGE_EXTS = new Set(
  typeof __ALLOWED_IMAGE_EXTS__ === "undefined"
    ? []
    : __ALLOWED_IMAGE_EXTS__,
);

function classifyFile(file: File): CollectedFile["kind"] {
  const filename = file.name.toLowerCase();
  const extension = filename.includes(".")
    ? filename.slice(filename.lastIndexOf(".") + 1)
    : "";

  if (
    ALLOWED_IMAGE_EXTS.has(extension) ||
    file.type.toLowerCase().startsWith("image/")
  ) {
    return "image";
  }
  if (filename === "classes.txt" || extension === "yaml" || extension === "yml") {
    return "classfile";
  }
  if (extension === "txt") {
    return "label";
  }
  if (extension === "zip") {
    return "zip";
  }
  return "other";
}

function collected(file: File, relPath: string): CollectedFile {
  return {
    file,
    relPath: relPath.replace(/^\/+/, "") || file.name,
    kind: classifyFile(file),
  };
}

function readFileEntry(entry: FileSystemEntryLike): Promise<CollectedFile> {
  return new Promise((resolve, reject) => {
    if (!entry.file) {
      reject(new Error(`파일 엔트리를 읽을 수 없습니다: ${entry.fullPath}`));
      return;
    }
    entry.file((file) => resolve(collected(file, entry.fullPath)));
  });
}

async function readDirectoryEntries(
  entry: FileSystemEntryLike,
): Promise<FileSystemEntryLike[]> {
  if (!entry.createReader) {
    return [];
  }
  const reader = entry.createReader();
  const all: FileSystemEntryLike[] = [];

  while (true) {
    const batch = await new Promise<FileSystemEntryLike[]>((resolve) => {
      reader.readEntries(resolve);
    });
    if (batch.length === 0) {
      return all;
    }
    all.push(...batch);
  }
}

async function walkEntry(
  entry: FileSystemEntryLike,
): Promise<CollectedFile[]> {
  if (entry.isFile) {
    return [await readFileEntry(entry)];
  }
  if (!entry.isDirectory) {
    return [];
  }

  const children = await readDirectoryEntries(entry);
  const nested = await Promise.all(children.map(walkEntry));
  return nested.flat();
}

async function collectDrop(event: DragEvent<HTMLDivElement>) {
  const itemResults = await Promise.all(
    Array.from(event.dataTransfer.items).map(async (item) => {
      const entry = (
        item as DataTransferItem & {
          webkitGetAsEntry?: () => FileSystemEntryLike | null;
        }
      ).webkitGetAsEntry?.();

      if (entry) {
        return walkEntry(entry);
      }

      const file = item.getAsFile();
      return file ? [collected(file, file.name)] : [];
    }),
  );

  return itemResults.flat();
}

export default function DropZone({ onCollect, disabled = false }: DropZoneProps) {
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  const collectInput = (files: FileList | null, isFolder: boolean) => {
    if (!files) {
      return;
    }
    onCollect(
      Array.from(files).map((file) =>
        collected(
          file,
          isFolder && file.webkitRelativePath
            ? file.webkitRelativePath
            : file.name,
        ),
      ),
    );
  };

  return (
    <div
      className={`drop-zone${dragging ? " drop-zone-active" : ""}`}
      onDragEnter={(event) => {
        event.preventDefault();
        if (!disabled) {
          setDragging(true);
        }
      }}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = disabled ? "none" : "copy";
      }}
      onDragLeave={(event) => {
        if (event.currentTarget === event.target) {
          setDragging(false);
        }
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        if (disabled) {
          return;
        }
        void collectDrop(event).then(onCollect);
      }}
    >
      <strong>이미지 · 라벨(.txt) · 클래스 파일 · 폴더 · zip</strong>
      <span>여기에 끌어다 놓으세요</span>
      <div className="drop-zone-actions">
        <button
          type="button"
          disabled={disabled}
          onClick={() => fileInputRef.current?.click()}
        >
          파일 선택
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => folderInputRef.current?.click()}
        >
          폴더 선택
        </button>
      </div>
      <input
        ref={fileInputRef}
        className="visually-hidden"
        type="file"
        multiple
        onChange={(event) => {
          collectInput(event.target.files, false);
          event.target.value = "";
        }}
      />
      <input
        ref={(element) => {
          folderInputRef.current = element;
          element?.setAttribute("webkitdirectory", "");
        }}
        className="visually-hidden"
        type="file"
        multiple
        onChange={(event) => {
          collectInput(event.target.files, true);
          event.target.value = "";
        }}
      />
    </div>
  );
}
