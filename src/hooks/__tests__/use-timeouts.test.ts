import { act, renderHook } from "@testing-library/react";
import { useTimeouts } from "../use-timeouts.js";

describe("useTimeouts Hook", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test("advances stages at configured timeout intervals", () => {
    const { result } = renderHook(() => useTimeouts([1000, 2500, 4000]));

    expect(result.current).toBe(-1);

    act(() => {
      jest.advanceTimersByTime(1000);
    });
    expect(result.current).toBe(0);

    act(() => {
      jest.advanceTimersByTime(1500);
    });
    expect(result.current).toBe(1);

    act(() => {
      jest.advanceTimersByTime(1500);
    });
    expect(result.current).toBe(2);
  });

  test("does not restart timers when inline array literals are recreated on rerender", () => {
    const { result, rerender } = renderHook(
      ({ tick }: { tick: number }) => {
        void tick;
        return useTimeouts([1000, 2000]);
      },
      { initialProps: { tick: 0 } }
    );

    act(() => {
      jest.advanceTimersByTime(600);
    });
    // Force parent rerender with a new [1000, 2000] array reference
    rerender({ tick: 1 });

    act(() => {
      jest.advanceTimersByTime(400);
    });
    // Should reach stage 0 at t=1000ms total (not reset at 600ms!)
    expect(result.current).toBe(0);
  });

  test("stops timers and returns -1 when active becomes false", () => {
    const { result, rerender } = renderHook(
      ({ active }) => useTimeouts([1000, 2000], active),
      { initialProps: { active: true } }
    );

    act(() => {
      jest.advanceTimersByTime(1000);
    });
    expect(result.current).toBe(0);

    rerender({ active: false });
    expect(result.current).toBe(-1);

    act(() => {
      jest.advanceTimersByTime(5000);
    });
    expect(result.current).toBe(-1);
  });

  test("resets stage immediately to -1 and restarts timers when resetKey changes", () => {
    const { result, rerender } = renderHook(
      ({ resetKey }) => useTimeouts([1000, 2000], true, resetKey),
      { initialProps: { resetKey: "req-1" } }
    );

    act(() => {
      jest.advanceTimersByTime(2000);
    });
    expect(result.current).toBe(1);

    rerender({ resetKey: "req-2" });
    expect(result.current).toBe(-1);

    act(() => {
      jest.advanceTimersByTime(1000);
    });
    expect(result.current).toBe(0);
  });
});
