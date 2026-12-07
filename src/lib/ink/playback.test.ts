import { afterEach, describe, expect, it, vi } from "vitest";
import { isAutoplayBlocked, runPlayback } from "./playback";

/** requestAnimationFrame を手で進められるようにする */
const fakeFrames = () => {
  let queue: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => queue.push(cb));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  return (now: number) => {
    const run = queue;
    queue = [];
    run.forEach((cb) => cb(now));
  };
};

/** 一度に 1 秒までしか進まない、描く側の代わり */
const fakePlayer = (total: number) => {
  let clock = 0;
  return {
    steps: [] as number[],
    step(dt: number) {
      this.steps.push(dt);
      clock += Math.min(1, dt);
      return clock >= total;
    },
    progress: () => clock / total,
    clock: () => clock,
  };
};

afterEach(() => vi.unstubAllGlobals());

describe("runPlayback", () => {
  it("別のタブから戻った時、曲の位置まで描き進める", () => {
    const frame = fakeFrames();
    const player = fakePlayer(100);
    const audio = { paused: false, ended: false, currentTime: 0 } as HTMLAudioElement;
    runPlayback({ player, audio });
    frame(0);
    audio.currentTime = 1;
    frame(1000);
    // 30 秒、画面の更新が止まっていた
    audio.currentTime = 31;
    frame(31000);
    expect(player.clock()).toBeCloseTo(31, 5);
    // 描く側の上限を超える時間を、一度に渡さない
    expect(Math.max(...player.steps)).toBeLessThanOrEqual(1);
  });

  it("追いつく途中で描き終えたら、そこで終える", () => {
    const frame = fakeFrames();
    const player = fakePlayer(10);
    const onDone = vi.fn();
    const audio = { paused: false, ended: false, currentTime: 0 } as HTMLAudioElement;
    runPlayback({ player, audio, onDone });
    frame(0);
    audio.currentTime = 40;
    frame(40000);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(player.clock()).toBeCloseTo(10, 5);
  });
});

describe("isAutoplayBlocked", () => {
  it("中断（AbortError）は自動再生の制限ではない", () => {
    expect(isAutoplayBlocked(new DOMException("interrupted", "AbortError"))).toBe(false);
    expect(isAutoplayBlocked(new DOMException("blocked", "NotAllowedError"))).toBe(true);
  });
});
