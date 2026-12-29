// Exact fixed-point decimal arithmetic for monetary values and unit quantities.
// Never uses JavaScript floating-point numbers. Internal scale is 10^18;
// inputs are limited to 10 fractional digits (matching numeric(24,10) in DB).

export const DECIMAL_SCALE = 18;
const SCALE_FACTOR = 10n ** BigInt(DECIMAL_SCALE);
const MAX_INPUT_FRACTION_DIGITS = 10;
const DECIMAL_PATTERN = /^([+-]?)(\d+)(?:\.(\d+))?$/;

export class DecimalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DecimalError';
  }
}

export class Decimal {
  // value = scaled integer (value / 10^18)
  private constructor(public readonly value: bigint) {}

  static readonly ZERO = new Decimal(0n);
  static readonly ONE = new Decimal(SCALE_FACTOR);

  static from(value: string | bigint | number): Decimal {
    if (typeof value === 'bigint') {
      return new Decimal(value * SCALE_FACTOR);
    }
    if (typeof value === 'number') {
      if (!Number.isSafeInteger(value)) {
        throw new DecimalError('Unsafe number rejected; pass a decimal string');
      }
      return new Decimal(BigInt(value) * SCALE_FACTOR);
    }
    if (typeof value !== 'string') {
      throw new DecimalError('Decimal input must be a string');
    }
    const trimmed = value.trim();
    const match = DECIMAL_PATTERN.exec(trimmed);
    if (!match) {
      throw new DecimalError(`Invalid decimal string: "${value}"`);
    }
    const [, sign, intPart, fracPart = ''] = match;
    if (fracPart.length > MAX_INPUT_FRACTION_DIGITS) {
      throw new DecimalError(`Too many fractional digits (max ${MAX_INPUT_FRACTION_DIGITS}): "${value}"`);
    }
    const digits = BigInt(intPart + fracPart.padEnd(DECIMAL_SCALE, '0'));
    return new Decimal(sign === '-' ? -digits : digits);
  }

  static tryFrom(value: unknown): Decimal | null {
    try {
      return Decimal.from(value as string);
    } catch {
      return null;
    }
  }

  private static fromScaled(value: bigint): Decimal {
    return new Decimal(value);
  }

  add(other: Decimal): Decimal {
    return Decimal.fromScaled(this.value + other.value);
  }

  sub(other: Decimal): Decimal {
    return Decimal.fromScaled(this.value - other.value);
  }

  mul(other: Decimal): Decimal {
    return Decimal.fromScaled(roundDiv(this.value * other.value, SCALE_FACTOR));
  }

  div(other: Decimal): Decimal {
    if (other.value === 0n) throw new DecimalError('Division by zero');
    return Decimal.fromScaled(roundDiv(this.value * SCALE_FACTOR, other.value));
  }

  compare(other: Decimal): -1 | 0 | 1 {
    if (this.value < other.value) return -1;
    if (this.value > other.value) return 1;
    return 0;
  }

  isZero(): boolean {
    return this.value === 0n;
  }

  isPositive(): boolean {
    return this.value > 0n;
  }

  isNegative(): boolean {
    return this.value < 0n;
  }

  abs(): Decimal {
    return Decimal.fromScaled(this.value < 0n ? -this.value : this.value);
  }

  // HALF_UP to nearest integer (used for discrete token counts).
  roundToInteger(): Decimal {
    return Decimal.fromScaled(roundDiv(this.value, SCALE_FACTOR) * SCALE_FACTOR);
  }

  negate(): Decimal {
    return Decimal.fromScaled(-this.value);
  }

  // Up to DECIMAL_SCALE fractional digits, trailing zeros stripped.
  toString(): string {
    const negative = this.value < 0n;
    const raw = (negative ? -this.value : this.value).toString().padStart(DECIMAL_SCALE + 1, '0');
    const intPart = raw.slice(0, raw.length - DECIMAL_SCALE);
    const fracPart = raw.slice(raw.length - DECIMAL_SCALE).replace(/0+$/, '');
    return `${negative ? '-' : ''}${intPart}${fracPart ? '.' + fracPart : ''}`;
  }

  // Fixed decimal string suitable for numeric(24,10) DB storage (HALF_UP).
  toFixed10(): string {
    const factor10 = 10n ** 8n; // 10^18 / 10^10
    const rounded = roundDiv(this.value, factor10);
    const negative = rounded < 0n;
    const raw = (negative ? -rounded : rounded).toString().padStart(11, '0');
    return `${negative ? '-' : ''}${raw.slice(0, raw.length - 10)}.${raw.slice(raw.length - 10)}`;
  }
}

// Rounded division of two scaled BigInts: round(a / b) HALF_UP.
function roundDiv(a: bigint, b: bigint): bigint {
  if (b === 0n) throw new DecimalError('Division by zero');
  const negative = (a < 0n) !== (b < 0n);
  const absA = a < 0n ? -a : a;
  const absB = b < 0n ? -b : b;
  const quotient = absA / absB;
  const remainder = absA % absB;
  const rounded = remainder * 2n >= absB ? quotient + 1n : quotient;
  return negative ? -rounded : rounded;
}

export type Money = {
  amount: string;
  currency: string;
};

export function normalizeCurrency(currency: string): string {
  const code = currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) {
    throw new DecimalError(`Invalid ISO-4217 currency code: "${currency}"`);
  }
  return code;
}

export function assertSameCurrency(a: string, b: string, context = 'operation'): string {
  const left = normalizeCurrency(a);
  const right = normalizeCurrency(b);
  if (left !== right) {
    throw new DecimalError(`Cannot perform ${context} across currencies ${left} and ${right}`);
  }
  return left;
}

export function addMoney(a: Money, b: Money, context = 'add'): Money {
  const currency = assertSameCurrency(a.currency, b.currency, context);
  return { amount: Decimal.from(a.amount).add(Decimal.from(b.amount)).toString(), currency };
}

export function compareMoney(a: Money, b: Money): -1 | 0 | 1 {
  assertSameCurrency(a.currency, b.currency, 'compare');
  return Decimal.from(a.amount).compare(Decimal.from(b.amount));
}

export function sumMoney(items: Money[], context = 'sum'): Money | null {
  if (items.length === 0) return null;
  const currency = normalizeCurrency(items[0].currency);
  let total = Decimal.ZERO;
  for (const item of items) {
    assertSameCurrency(currency, item.currency, context);
    total = total.add(Decimal.from(item.amount));
  }
  return { amount: total.toString(), currency };
}
