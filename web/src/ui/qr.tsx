import QRCode from "qrcode";
import { useMemo } from "react";

type Props = {
  value: string;
  size?: number;
  dark?: string;
  accent?: string;
  /** Printed: square modules in one ink on a square field, as on the back of a real card. */
  plain?: boolean;
};

/** A QR drawn with soft modules and roast-colored finders (or, `plain`, square and in one ink). Readable by any scanner. */
export function Qr({ value, size = 180, dark = "#1b1612", accent = "#7a4328", plain = false }: Props) {
  const code = useMemo(() => QRCode.create(value, { errorCorrectionLevel: "M" }), [value]);
  const count = code.modules.size;
  const data = code.modules.data;
  if (plain) {
    // one path of whole cells, edge to edge: crisp at any size, nothing rounded
    let d = "";
    for (let y = 0; y < count; y += 1) {
      for (let x = 0; x < count; x += 1) {
        if (data[y * count + x]) d += `M${x + 1} ${y + 1}h1v1h-1z`;
      }
    }
    return (
      <svg width={size} height={size} viewBox={`0 0 ${count + 2} ${count + 2}`} shapeRendering="crispEdges" role="img" aria-label={value} data-testid="qr">
        <rect width={count + 2} height={count + 2} fill="#fff" />
        <path d={d} fill={dark} />
      </svg>
    );
  }
  const cell = size / (count + 2);
  const dots: { x: number; y: number; finder: boolean }[] = [];
  for (let y = 0; y < count; y += 1) {
    for (let x = 0; x < count; x += 1) {
      if (!data[y * count + x]) continue;
      const finder =
        (x < 7 && y < 7) || (x >= count - 7 && y < 7) || (x < 7 && y >= count - 7);
      dots.push({ x, y, finder });
    }
  }
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={value} data-testid="qr">
      <rect width={size} height={size} rx={size * 0.1} fill="#fff" />
      {dots.map((dot) => (
        <rect
          key={`${dot.x}-${dot.y}`}
          x={(dot.x + 1) * cell + cell * 0.08}
          y={(dot.y + 1) * cell + cell * 0.08}
          width={cell * 0.84}
          height={cell * 0.84}
          rx={dot.finder ? cell * 0.18 : cell * 0.42}
          fill={dot.finder ? accent : dark}
        />
      ))}
    </svg>
  );
}
