/**
 * money.ts - Exact integer minor-unit (BigInt) financial string utilities.
 * Never uses IEEE-754 floating-point arithmetic for monetary math or formatting.
 */

const MONEY_PATTERN = /^(-)?(\d+)(?:\.(\d+))?$/;
const STRICT_INPUT_PATTERN = /^\d{1,12}(?:\.\d{1,2})?$/;
const ZERO = BigInt(0);
const HUNDRED = BigInt(100);

export function parseMinorUnits(value: string | null | undefined): bigint {
  if (!value) return ZERO;
  const trimmed = value.trim();
  const match = MONEY_PATTERN.exec(trimmed);
  if (!match) return ZERO;
  const neg = Boolean(match[1]);
  const whole = BigInt(match[2]);
  const fracRaw = match[3] || "";
  const fracPadded = (fracRaw + "00").slice(0, 2);
  const minor = whole * HUNDRED + BigInt(fracPadded);
  return neg ? -minor : minor;
}

export function minorUnitsToDecimalString(minor: bigint): string {
  const neg = minor < ZERO;
  const abs = neg ? -minor : minor;
  const whole = abs / HUNDRED;
  const cents = abs % HUNDRED;
  return `${neg ? "-" : ""}${whole.toString()}.${cents.toString().padStart(2, "0")}`;
}

export function formatMinorUnits(minor: bigint, currency?: string): string {
  const neg = minor < ZERO;
  const abs = neg ? -minor : minor;
  const wholeStr = (abs / HUNDRED).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const centsStr = (abs % HUNDRED).toString().padStart(2, "0");
  const formatted = `${neg ? "-" : ""}${wholeStr}.${centsStr}`;
  return currency ? `${currency} ${formatted}` : formatted;
}

export function addMoneyStrings(a: string | null | undefined, b: string | null | undefined): string {
  return minorUnitsToDecimalString(parseMinorUnits(a) + parseMinorUnits(b));
}

export function subtractMoneyStrings(a: string | null | undefined, b: string | null | undefined): string {
  return minorUnitsToDecimalString(parseMinorUnits(a) - parseMinorUnits(b));
}

export function sumMoneyStrings(values: Array<string | null | undefined>): string {
  let total = ZERO;
  for (const v of values) {
    total += parseMinorUnits(v);
  }
  return minorUnitsToDecimalString(total);
}

export function compareMoneyStrings(a: string, b: string): -1 | 0 | 1 {
  const ma = parseMinorUnits(a);
  const mb = parseMinorUnits(b);
  if (ma < mb) return -1;
  if (ma > mb) return 1;
  return 0;
}

export function isValidPositiveMoneyInput(value: string): boolean {
  const trimmed = value.trim();
  if (!STRICT_INPUT_PATTERN.test(trimmed)) return false;
  return parseMinorUnits(trimmed) > ZERO;
}

/**
 * Converts a validated decimal string to a JavaScript number strictly at the final
 * chart-rendering boundary (Recharts SVG layout coordinates). Never use for math.
 */
export function toChartPlotValue(decimalStr: string | null | undefined): number {
  const minor = parseMinorUnits(decimalStr);
  return Number(minor) / 100;
}
