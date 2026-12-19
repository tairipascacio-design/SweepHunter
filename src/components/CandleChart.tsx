import { Candle, LiquidityLevel } from '../types/trading';

interface CandleChartProps {
  candles: Candle[];
  levels: LiquidityLevel[];
  symbol: string;
  interval: string;
  lastBid?: number;
}

function formatPrice(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (value >= 10000) return value.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  if (value >= 100) return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (value >= 1) return value.toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  return value.toLocaleString('en-US', { minimumFractionDigits: 5, maximumFractionDigits: 5 });
}

export function CandleChart({ candles, levels, symbol, interval, lastBid }: CandleChartProps) {
  if (!candles || candles.length === 0) {
    return (
      <div className="deco-panel flex h-[360px] flex-col items-center justify-center text-sm text-[#A89F8D]">
        <p className="font-medium text-[#F4EFE4]">Cargando velas reales de Hyperliquid Mainnet…</p>
        <p className="mt-1 text-xs text-[#7A7161]">
          {symbol} · {interval}
        </p>
      </div>
    );
  }

  const width = 920;
  const height = 360;
  const padLeft = 16;
  const padRight = 84;
  const padTop = 20;
  const padBottom = 28;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const visibleCandles = candles.slice(-72);
  let minPrice = Math.min(...visibleCandles.map((c) => c.low));
  let maxPrice = Math.max(...visibleCandles.map((c) => c.high));

  const span = maxPrice - minPrice || maxPrice * 0.01 || 1;
  const nearbyLevels = levels.filter(
    (l) => l.price >= minPrice - span * 0.35 && l.price <= maxPrice + span * 0.35
  );
  for (const lvl of nearbyLevels) {
    if (lvl.price < minPrice) minPrice = lvl.price;
    if (lvl.price > maxPrice) maxPrice = lvl.price;
  }

  const finalSpan = maxPrice - minPrice || 1;
  const paddedMin = minPrice - finalSpan * 0.06;
  const paddedMax = maxPrice + finalSpan * 0.06;
  const priceRange = paddedMax - paddedMin;

  const yOf = (p: number) => padTop + ((paddedMax - p) / priceRange) * plotH;
  const stepX = plotW / Math.max(visibleCandles.length, 1);
  const candleW = Math.max(3, Math.min(10, stepX * 0.62));

  const gridTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => paddedMax - t * priceRange);
  const lastCandle = visibleCandles[visibleCandles.length - 1];
  const currentPx = lastBid && lastBid > 0 ? lastBid : lastCandle.close;

  return (
    <div className="deco-panel">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#272219] px-4 py-3 text-xs">
        <div className="flex items-center gap-3 text-[#C6BFA8]">
          <span className="font-semibold text-[#F4EFE4]">{symbol}-PERP</span>
          <span aria-hidden="true" className="text-[#4B4232]">·</span>
          <span className="font-mono-num text-[#A89F8D]">{interval}</span>
          <span aria-hidden="true" className="text-[#4B4232]">·</span>
          <span className="text-[#8F8776]">{visibleCandles.length} velas reales (Mainnet)</span>
        </div>
        <div className="flex items-center gap-3 text-[#8F8776]">
          <span>PDH/PDL continua</span>
          <span aria-hidden="true" className="text-[#3D3424]">/</span>
          <span>Swings punteada</span>
          <span aria-hidden="true" className="text-[#3D3424]">/</span>
          <span className="text-[#6B6253]">Consumido atenuado</span>
        </div>
      </div>

      <div className="w-full overflow-hidden px-1 py-2">
        <svg viewBox={`0 0 ${width} ${height}`} className="h-[340px] w-full" role="img" aria-label={`Gráfico de velas ${symbol}`}>
          {gridTicks.map((tick, i) => {
            const y = yOf(tick);
            return (
              <g key={i}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={width - padRight}
                  y2={y}
                  stroke="#201C15"
                  strokeWidth={1}
                />
                <text
                  x={width - padRight + 8}
                  y={y + 4}
                  fill="#7A7161"
                  fontSize="10"
                  fontFamily="IBM Plex Mono, monospace"
                >
                  {formatPrice(tick)}
                </text>
              </g>
            );
          })}

          {nearbyLevels.map((lvl) => {
            const y = yOf(lvl.price);
            const isPd = lvl.kind === 'PDH' || lvl.kind === 'PDL';
            const isConsumed = lvl.status === 'CONSUMED';
            const stroke = isConsumed
              ? '#4B4232'
              : lvl.side === 'HIGH'
                ? '#C8A252'
                : '#7DA8A0';
            return (
              <g key={lvl.id} opacity={isConsumed ? 0.45 : 0.85}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={width - padRight}
                  y2={y}
                  stroke={stroke}
                  strokeWidth={isPd ? 1.25 : 1}
                  strokeDasharray={isPd ? undefined : '4 4'}
                />
                <text
                  x={padLeft + 6}
                  y={y - 4}
                  fill={stroke}
                  fontSize="9"
                  fontFamily="IBM Plex Mono, monospace"
                >
                  {lvl.kind === 'SWING_HIGH' ? 'SH' : lvl.kind === 'SWING_LOW' ? 'SL' : lvl.kind}
                  {isConsumed ? ' (CONSUMED)' : ''} · {formatPrice(lvl.price)}
                </text>
              </g>
            );
          })}

          {visibleCandles.map((c, idx) => {
            const cx = padLeft + idx * stepX + stepX / 2;
            const bull = c.close >= c.open;
            const color = bull ? '#3D9A73' : '#C74A4A';
            const highY = yOf(c.high);
            const lowY = yOf(c.low);
            const bodyTop = yOf(Math.max(c.open, c.close));
            const bodyBot = yOf(Math.min(c.open, c.close));
            const bodyH = Math.max(1.5, bodyBot - bodyTop);

            return (
              <g key={c.openTime}>
                <line x1={cx} y1={highY} x2={cx} y2={lowY} stroke={color} strokeWidth={1.1} />
                <rect
                  x={cx - candleW / 2}
                  y={bodyTop}
                  width={candleW}
                  height={bodyH}
                  fill={color}
                  opacity={bull ? 0.92 : 0.88}
                />
              </g>
            );
          })}

          {currentPx >= paddedMin && currentPx <= paddedMax && (
            <g>
              <line
                x1={padLeft}
                y1={yOf(currentPx)}
                x2={width - padRight}
                y2={yOf(currentPx)}
                stroke="#E2C275"
                strokeWidth={1}
                strokeDasharray="2 3"
                opacity={0.75}
              />
              <rect
                x={width - padRight + 2}
                y={yOf(currentPx) - 9}
                width={76}
                height={18}
                fill="#221D15"
                stroke="#C8A252"
                strokeWidth={0.6}
              />
              <text
                x={width - padRight + 8}
                y={yOf(currentPx) + 3.5}
                fill="#F4EFE4"
                fontSize="10"
                fontFamily="IBM Plex Mono, monospace"
                fontWeight={500}
              >
                {formatPrice(currentPx)}
              </text>
            </g>
          )}
        </svg>
      </div>
    </div>
  );
}
