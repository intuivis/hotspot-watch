import { useEffect, useRef, useState } from 'react';
import type { TelemetryPoint } from '../types/dmr.ts';
import { formatClockTime } from '../lib/dmrData.ts';

interface SignalScopeProps {
  points: TelemetryPoint[];
  berAlertThreshold: number;
  theme: 'dark' | 'light';
}

export function SignalScope({ points, berAlertThreshold, theme }: SignalScopeProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [dims, setDims] = useState({ width: 640, height: 240 });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(260, Math.floor(entry.contentRect.width));
        const h = Math.max(190, Math.floor(entry.contentRect.height));
        setDims({ width: w, height: h });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const { width, height } = dims;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.scale(dpr, dpr);

    const isDark = theme === 'dark';
    const padL = 44;
    const padR = 44;
    const padT = 18;
    const padB = 26;
    const plotW = Math.max(10, width - padL - padR);
    const plotH = Math.max(10, height - padT - padB);

    const gridColor = isDark ? 'rgba(148, 163, 184, 0.12)' : 'rgba(15, 23, 42, 0.08)';
    const labelColor = isDark ? '#7E8DA3' : '#64748B';
    const bgColor = isDark ? '#0B0F16' : '#F8FAFC';
    const berLineColor = '#0EA5E9';
    const berFillTop = isDark ? 'rgba(14, 165, 233, 0.22)' : 'rgba(14, 165, 233, 0.14)';
    const berFillBottom = 'rgba(14, 165, 233, 0.0)';
    const lossLineColor = '#F59E0B';
    const alertColor = '#EF4444';

    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, width, height);

    const maxBer = Math.max(
      2.5,
      Math.ceil((berAlertThreshold + 0.5) * 2) / 2,
      ...points.map((p) => (Number.isFinite(p.ber) ? p.ber + 0.3 : 0)),
    );
    const maxLoss = Math.max(
      2,
      Math.ceil(Math.max(0, ...points.map((p) => (Number.isFinite(p.loss) ? p.loss + 0.3 : 0)))),
    );

    // Horizontal coordinate grid lines (4 intervals)
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i += 1) {
      const y = padT + (plotH * i) / 4;
      ctx.strokeStyle = gridColor;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();

      const berTick = ((maxBer * (4 - i)) / 4).toFixed(1);
      ctx.fillStyle = labelColor;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${berTick}%`, padL - 6, y);

      const lossTick = ((maxLoss * (4 - i)) / 4).toFixed(1);
      ctx.textAlign = 'left';
      ctx.fillText(`${lossTick}%`, padL + plotW + 6, y);
    }

    // Vertical grid lines (time ticks)
    for (let i = 0; i <= 6; i += 1) {
      const x = padL + (plotW * i) / 6;
      ctx.strokeStyle = gridColor;
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();

      if (points.length > 1) {
        const idx = Math.min(points.length - 1, Math.round(((points.length - 1) * i) / 6));
        const label = formatClockTime(points[idx].timestamp).slice(0, 5);
        ctx.fillStyle = labelColor;
        ctx.textAlign = i === 0 ? 'left' : i === 6 ? 'right' : 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(label, x, padT + plotH + 7);
      }
    }

    // Threshold line for high BER
    const threshY = padT + plotH * (1 - Math.min(1, berAlertThreshold / maxBer));
    ctx.save();
    ctx.strokeStyle = isDark ? 'rgba(239, 68, 68, 0.5)' : 'rgba(239, 68, 68, 0.6)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(padL, threshY);
    ctx.lineTo(padL + plotW, threshY);
    ctx.stroke();
    ctx.restore();

    if (points.length < 2) {
      ctx.fillStyle = labelColor;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '12px "Plus Jakarta Sans", sans-serif';
      ctx.fillText('Waiting for signal telemetry...', padL + plotW / 2, padT + plotH / 2);
      return;
    }

    const xFor = (i: number) => padL + (plotW * i) / (points.length - 1);
    const yBer = (v: number) => padT + plotH * (1 - Math.min(1, Math.max(0, v / maxBer)));
    const yLoss = (v: number) =>
      padT + plotH * (1 - Math.min(1, Math.max(0, (Number.isFinite(v) ? v : 0) / maxLoss)));

    // Active carrier tint bands behind traces
    const stepW = plotW / (points.length - 1);
    for (let i = 0; i < points.length; i += 1) {
      if (!points[i].active) continue;
      const x = xFor(i);
      ctx.fillStyle =
        points[i].source === 'RF'
          ? isDark
            ? 'rgba(245, 158, 11, 0.08)'
            : 'rgba(245, 158, 11, 0.11)'
          : isDark
            ? 'rgba(14, 165, 233, 0.07)'
            : 'rgba(14, 165, 233, 0.09)';
      ctx.fillRect(x - stepW / 2, padT, stepW + 0.5, plotH);
    }

    // BER area fill
    const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
    grad.addColorStop(0, berFillTop);
    grad.addColorStop(1, berFillBottom);
    ctx.beginPath();
    ctx.moveTo(xFor(0), padT + plotH);
    for (let i = 0; i < points.length; i += 1) {
      ctx.lineTo(xFor(i), yBer(points[i].ber));
    }
    ctx.lineTo(xFor(points.length - 1), padT + plotH);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    // BER solid line
    ctx.beginPath();
    ctx.strokeStyle = berLineColor;
    ctx.lineWidth = 1.75;
    for (let i = 0; i < points.length; i += 1) {
      const x = xFor(i);
      const y = yBer(points[i].ber);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Packet Loss dashed line
    ctx.save();
    ctx.beginPath();
    ctx.strokeStyle = lossLineColor;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 3]);
    for (let i = 0; i < points.length; i += 1) {
      const x = xFor(i);
      const y = yLoss(points[i].loss ?? 0);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();

    // Highlight active non-zero BER spikes
    for (let i = 0; i < points.length; i += 1) {
      if (!points[i].active || points[i].ber <= 0) continue;
      ctx.fillStyle = points[i].ber > berAlertThreshold ? alertColor : berLineColor;
      ctx.beginPath();
      ctx.arc(xFor(i), yBer(points[i].ber), 2.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Highlight active non-zero Packet Loss spikes
    for (let i = 0; i < points.length; i += 1) {
      const lv = points[i].loss ?? 0;
      if (!points[i].active || lv <= 0) continue;
      ctx.fillStyle = lossLineColor;
      ctx.beginPath();
      ctx.arc(xFor(i), yLoss(lv), 2.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Hover crosshair
    if (hoverIdx !== null && hoverIdx >= 0 && hoverIdx < points.length) {
      const pt = points[hoverIdx];
      const hx = xFor(hoverIdx);
      const hyBer = yBer(pt.ber);
      const hyLoss = yLoss(pt.loss ?? 0);

      ctx.strokeStyle = isDark ? 'rgba(226, 232, 240, 0.35)' : 'rgba(15, 23, 42, 0.25)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx, padT);
      ctx.lineTo(hx, padT + plotH);
      ctx.stroke();

      ctx.fillStyle = pt.ber > berAlertThreshold ? alertColor : berLineColor;
      ctx.beginPath();
      ctx.arc(hx, hyBer, 3.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = lossLineColor;
      ctx.beginPath();
      ctx.arc(hx, hyLoss, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }, [points, dims, berAlertThreshold, theme, hoverIdx]);

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (points.length < 2) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const padL = 44;
    const padR = 44;
    const plotW = Math.max(10, rect.width - padL - padR);
    const ratio = Math.min(1, Math.max(0, (x - padL) / plotW));
    setHoverIdx(Math.round(ratio * (points.length - 1)));
  };

  const hovered = hoverIdx !== null ? points[hoverIdx] : null;
  const latest = points.length > 0 ? points[points.length - 1] : null;
  const readout = hovered || latest;

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between gap-4 pb-3">
        <div className="flex items-center gap-3 text-xs">
          <span className="font-medium text-slate-900 dark:text-slate-100">Signal trace</span>
          <span className="text-slate-400 dark:text-slate-600" aria-hidden="true">·</span>
          <span className="text-sky-600 dark:text-sky-400 font-mono tabular-nums">BER %</span>
          <span className="text-amber-600 dark:text-amber-400 font-mono tabular-nums">Loss %</span>
        </div>
        {readout && (
          <div className="flex items-center gap-2.5 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
            <span>{formatClockTime(readout.timestamp)}</span>
            <span aria-hidden="true">·</span>
            <span className={readout.ber > berAlertThreshold ? 'text-rose-500 font-medium' : 'text-sky-600 dark:text-sky-400'}>
              {readout.ber.toFixed(2)}%
            </span>
            <span aria-hidden="true">·</span>
            <span className="text-amber-600 dark:text-amber-400">
              {(readout.loss ?? 0).toFixed(1)}% loss
            </span>
          </div>
        )}
      </div>

      <div
        ref={containerRef}
        className="relative flex-1 min-h-[200px] w-full overflow-hidden rounded-lg border border-slate-200 dark:border-slate-800/80"
      >
        <canvas
          ref={canvasRef}
          className="absolute inset-0 block w-full h-full cursor-crosshair"
          onMouseMove={handleMouseMove}
          onMouseLeave={() => setHoverIdx(null)}
          aria-label="Real-time BER percentage and packet loss percentage trace"
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 text-[11px] text-slate-500 dark:text-slate-400">
        <span className="font-mono tabular-nums">
          90s window · Alert line {berAlertThreshold.toFixed(1)}% BER · Loss % (right axis)
        </span>
        <span>{hovered ? 'Inspecting sample' : 'Hover trace to inspect'}</span>
      </div>
    </div>
  );
}
