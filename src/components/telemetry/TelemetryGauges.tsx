import React, { useId } from 'react';

export const Sparkline: React.FC<{
  values: number[];
  minVal?: number;
  maxVal?: number;
  color: string;
  height?: number;
  width?: number;
  showDot?: boolean;
  label?: string;
}> = React.memo(
  ({
    values,
    minVal,
    maxVal,
    color,
    height = 34,
    width = 140,
    showDot = true,
    label,
  }) => {
    const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
    const safeValues = values.length > 1 ? values : [values[0] ?? 0, values[0] ?? 0];
    const computedMin = minVal !== undefined ? minVal : Math.min(0, ...safeValues);
    const computedMax = Math.max(maxVal ?? 0, ...safeValues, computedMin + 1);
    const span = Math.max(0.0001, computedMax - computedMin);
    const padX = 3;
    const padY = 4;
    const innerW = Math.max(1, width - padX * 2);
    const innerH = Math.max(1, height - padY * 2);

    const points = safeValues.map((v, i) => {
      const x =
        safeValues.length === 1
          ? padX + innerW
          : padX + (i / (safeValues.length - 1)) * innerW;
      const norm = Math.min(1, Math.max(0, (v - computedMin) / span));
      const y = padY + (1 - norm) * innerH;
      return { x: Number(x.toFixed(2)), y: Number(y.toFixed(2)) };
    });

    const linePath = points
      .map((pt, i) => `${i === 0 ? 'M' : 'L'}${pt.x} ${pt.y}`)
      .join(' ');
    const first = points[0] ?? { x: padX, y: height - padY };
    const last = points[points.length - 1] ?? { x: width - padX, y: height - padY };
    const areaPath = `${linePath} L${last.x} ${height - 1} L${first.x} ${height - 1} Z`;
    const gradId = `tm-spark-grad-${uid}`;

    const a11yProps = label
      ? { role: 'img' as const, 'aria-label': label }
      : { 'aria-hidden': true as const };

    return (
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        data-slot="sparkline"
        className="tm-sparkline"
        focusable="false"
        {...a11yProps}
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.34" />
            <stop offset="100%" stopColor={color} stopOpacity="0.01" />
          </linearGradient>
        </defs>
        <path d={areaPath} fill={`url(#${gradId})`} />
        <path
          d={linePath}
          fill="none"
          stroke={color}
          strokeWidth={1.65}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {showDot ? (
          <g className="tm-sparkline__terminal">
            <circle cx={last.x} cy={last.y} r={4.2} fill={color} fillOpacity={0.28} />
            <circle cx={last.x} cy={last.y} r={2.2} fill={color} />
          </g>
        ) : null}
      </svg>
    );
  },
);

export const CircularGauge: React.FC<{
  percentage: number;
  size?: number;
  strokeWidth?: number;
  color: string;
  label?: React.ReactNode;
  caption?: React.ReactNode;
}> = React.memo(({ percentage, size = 50, strokeWidth = 4.2, color, label, caption }) => {
  const clamped = Math.min(100, Math.max(0, Number.isFinite(percentage) ? percentage : 0));
  const radius = Math.max(1, (size - strokeWidth) / 2);
  const circumference = Number((2 * Math.PI * radius).toFixed(3));
  const strokeDashoffset = Number((circumference * (1 - clamped / 100)).toFixed(3));
  const center = size / 2;

  return (
    <div
      className="tm-gauge"
      data-slot="circular-gauge"
      data-value={Math.round(clamped)}
    >
      <div className="tm-gauge__dial" style={{ width: size, height: size }}>
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          className="tm-gauge__svg"
          aria-hidden="true"
          focusable="false"
        >
          <circle
            cx={center}
            cy={center}
            r={radius}
            className="tm-gauge__track"
            strokeWidth={strokeWidth}
            fill="transparent"
          />
          <circle
            cx={center}
            cy={center}
            r={radius}
            stroke={color}
            strokeWidth={strokeWidth}
            strokeDasharray={circumference}
            strokeDashoffset={strokeDashoffset}
            strokeLinecap="round"
            fill="transparent"
            className="tm-gauge__arc"
          />
        </svg>
        <span className="tm-gauge__label">
          {label ?? `${Math.round(clamped)}%`}
        </span>
      </div>
      {caption ? <span className="tm-gauge__caption">{caption}</span> : null}
    </div>
  );
});
