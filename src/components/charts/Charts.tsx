// Lightweight SVG charts (no chart library). They scale with their container through the viewBox.
// Each chart also exposes its numbers to assistive technology through a visually hidden table.

type Series = { name: string; color: string; values: number[] };

function niceMax(max: number): number {
  if (max <= 0) return 1;
  const pow = Math.pow(10, Math.floor(Math.log10(max)));
  const n = max / pow;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return step * pow;
}

export function Legend({ items }: { items: { name: string; color: string }[] }) {
  return (
    <div className="chart-legend">
      {items.map((s) => (
        <span key={s.name}>
          <span className="legend-dot" style={{ background: s.color }} />
          {s.name}
        </span>
      ))}
    </div>
  );
}

export function LineChart({
  series,
  xLabels,
  title,
  height = 230,
}: {
  series: Series[];
  xLabels: string[];
  title: string;
  height?: number;
}) {
  const W = 640;
  const H = height;
  const pad = { l: 48, r: 26, t: 12, b: 28 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const n = series[0]?.values.length ?? 0;
  const max = niceMax(Math.max(...series.flatMap((s) => s.values)));
  const x = (i: number) => pad.l + (n <= 1 ? 0 : (i / (n - 1)) * iw);
  const y = (v: number) => pad.t + ih - (v / max) * ih;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * max);

  return (
    <div>
      <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title}>
        <title>{title}</title>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="#ddeaea" strokeWidth={1} />
            <text x={pad.l - 8} y={y(t) + 4} textAnchor="end">{Math.round(t).toLocaleString("vi-VN")}</text>
          </g>
        ))}
        {xLabels.map((label, i) => {
          const idx = Math.round((i / Math.max(1, xLabels.length - 1)) * (n - 1));
          return (
            <text key={label} x={x(idx)} y={H - 8} textAnchor="middle">{label}</text>
          );
        })}
        {series.map((s, si) => {
          const pts = s.values.map((v, i) => `${x(i)},${y(v)}`).join(" ");
          return (
            <g key={s.name}>
              {si === 0 ? (
                <polygon points={`${x(0)},${y(0)} ${pts} ${x(n - 1)},${y(0)}`} fill={s.color} opacity={0.08} />
              ) : null}
              <polyline points={pts} fill="none" stroke={s.color} strokeWidth={si === 0 ? 2.5 : 2} strokeDasharray={si === 0 ? undefined : "5 4"} strokeLinejoin="round" strokeLinecap="round" />
            </g>
          );
        })}
      </svg>
      <table className="sr-only">
        <caption>{title}</caption>
        <thead>
          <tr><th>#</th>{series.map((s) => <th key={s.name}>{s.name}</th>)}</tr>
        </thead>
        <tbody>
          {Array.from({ length: n }, (_, i) => (
            <tr key={i}><td>{i + 1}</td>{series.map((s) => <td key={s.name}>{s.values[i]}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function BarChart({
  groups,
  series,
  title,
  height = 230,
}: {
  groups: string[];
  series: Series[];
  title: string;
  height?: number;
}) {
  const W = 640;
  const H = height;
  const pad = { l: 48, r: 26, t: 12, b: 30 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const max = niceMax(Math.max(...series.flatMap((s) => s.values)));
  const y = (v: number) => pad.t + ih - (v / max) * ih;
  const groupW = iw / groups.length;
  const barW = Math.min(26, (groupW * 0.7) / series.length);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * max);

  return (
    <div>
      <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title}>
        <title>{title}</title>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="#ddeaea" strokeWidth={1} />
            <text x={pad.l - 8} y={y(t) + 4} textAnchor="end">{Math.round(t).toLocaleString("vi-VN")}</text>
          </g>
        ))}
        {groups.map((g, gi) => {
          const gx = pad.l + gi * groupW + groupW / 2;
          return (
            <g key={g}>
              {series.map((s, si) => {
                const bx = gx - (barW * series.length) / 2 + si * barW;
                const v = s.values[gi];
                return <rect key={s.name} x={bx + 1} y={y(v)} width={barW - 2} height={y(0) - y(v)} rx={4} fill={s.color} />;
              })}
              <text x={gx} y={H - 10} textAnchor="middle">{g}</text>
            </g>
          );
        })}
      </svg>
      <table className="sr-only">
        <caption>{title}</caption>
        <thead>
          <tr><th>Nhóm</th>{series.map((s) => <th key={s.name}>{s.name}</th>)}</tr>
        </thead>
        <tbody>
          {groups.map((g, gi) => (
            <tr key={g}><td>{g}</td>{series.map((s) => <td key={s.name}>{s.values[gi]}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
