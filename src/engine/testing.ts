import type { Clock, IdSource, RandomSource } from "../shared/domain";

export class TestClock implements Clock {
  constructor(private value: string) {}
  now(): string { return this.value }
  set(value: string): void { this.value = value }
  advance(milliseconds: number): void {
    this.value = new Date(Date.parse(this.value) + milliseconds).toISOString();
  }
}

export class SequenceRandom implements RandomSource {
  readonly calls: string[] = [];
  constructor(private readonly values: number[] = [], private readonly fallback = 0.5) {}
  next(label: string): number {
    this.calls.push(label);
    const value = this.values.length ? this.values.shift()! : this.fallback;
    if (!(value >= 0 && value < 1)) throw new Error(`Random sample out of range: ${value}`);
    return value;
  }
}

export class SequenceIds implements IdSource {
  private counter = 0;
  next(label: string): string {
    this.counter += 1;
    return `${label}-${this.counter}`;
  }
}

