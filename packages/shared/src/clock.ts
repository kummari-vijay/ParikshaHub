export interface Clock {
  now(): Date;
  nowMs(): number;
}

export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }

  nowMs(): number {
    return Date.now();
  }
}

export class FakeClock implements Clock {
  private currentMs: number;

  constructor(initial: Date | number = new Date('2026-12-01T09:00:00.000Z')) {
    this.currentMs = typeof initial === 'number' ? initial : initial.getTime();
  }

  now(): Date {
    return new Date(this.currentMs);
  }

  nowMs(): number {
    return this.currentMs;
  }

  advanceByMs(ms: number): void {
    this.currentMs += ms;
  }

  setNow(date: Date | number): void {
    this.currentMs = typeof date === 'number' ? date : date.getTime();
  }
}
