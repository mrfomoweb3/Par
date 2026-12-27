import { afterEach, describe, expect, it, vi } from "vitest";
import { configureIdle, isIdle, onWake, pace, streamClosed, streamOpened, touch } from "../src/activity.js";

describe("idle mode", () => {
  afterEach(() => {
    vi.useRealTimers();
    configureIdle(0);
  });

  it("goes idle after the quiet period and wakes on the next request", () => {
    vi.useFakeTimers();
    configureIdle(1_000);
    touch();
    expect(isIdle()).toBe(false);
    expect(pace(6_000, 60_000)).toBe(6_000);
    vi.advanceTimersByTime(1_001);
    expect(isIdle()).toBe(true);
    expect(pace(6_000, 60_000)).toBe(60_000);
    const woke = vi.fn();
    const off = onWake(woke);
    touch();
    expect(woke).toHaveBeenCalledOnce();
    expect(isIdle()).toBe(false);
    off();
  });

  it("never idles while a dashboard stream is open", () => {
    vi.useFakeTimers();
    configureIdle(1_000);
    streamOpened();
    vi.advanceTimersByTime(5_000);
    expect(isIdle()).toBe(false);
    streamClosed();
    vi.advanceTimersByTime(1_001);
    expect(isIdle()).toBe(true);
  });

  it("is off when configured with 0", () => {
    vi.useFakeTimers();
    configureIdle(0);
    vi.advanceTimersByTime(10_000_000);
    expect(isIdle()).toBe(false);
  });
});
