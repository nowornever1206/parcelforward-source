"use client";

export function PrintButton({ other, otherLabel }: { other?: string; otherLabel?: string } = {}) {
  return (
    <div className="print-hide row-wrap" style={{ padding: 12 }}>
      <button type="button" className="btn btn-primary" onClick={() => window.print()}>In / lưu PDF</button>
      {other ? <a className="btn btn-outline" href={other}>{otherLabel}</a> : null}
    </div>
  );
}
