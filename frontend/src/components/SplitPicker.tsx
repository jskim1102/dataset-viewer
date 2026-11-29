interface SplitPickerProps {
  splits: { split: string; image_count: number }[];
  value: string | null;
  onChange: (split: string | null) => void;
}

const SPLIT_PRIORITY = new Map([
  ["train", 0],
  ["val", 1],
  ["test", 2],
]);

export default function SplitPicker({
  splits,
  value,
  onChange,
}: SplitPickerProps) {
  if (splits.length < 2) {
    return null;
  }

  const sorted = [...splits].sort((left, right) => {
    const leftPriority = SPLIT_PRIORITY.get(left.split) ?? 3;
    const rightPriority = SPLIT_PRIORITY.get(right.split) ?? 3;
    return (
      leftPriority - rightPriority ||
      left.split.localeCompare(right.split)
    );
  });
  const total = sorted.reduce((sum, split) => sum + split.image_count, 0);

  return (
    <div className="split-picker" aria-label="데이터 분할">
      <button
        className={value === null ? "is-active" : undefined}
        type="button"
        aria-pressed={value === null}
        onClick={() => onChange(null)}
      >
        전체 <span>{total.toLocaleString()}</span>
      </button>
      {sorted.map((entry) => (
        <button
          key={entry.split}
          className={value === entry.split ? "is-active" : undefined}
          type="button"
          aria-pressed={value === entry.split}
          onClick={() => onChange(entry.split)}
        >
          {entry.split} <span>{entry.image_count.toLocaleString()}</span>
        </button>
      ))}
    </div>
  );
}
