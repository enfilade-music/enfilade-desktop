import { describe, expect, it } from "vitest";
import { PlayerEngine } from "../src/player/engine";

describe("Desktop PlayerEngine", () => {
  it("plays queue and advances next/previous", () => {
    const engine = new PlayerEngine();
    engine.playQueue([
      { id: "1", title: "Track 1", artist: "Artist", durationMs: 10000 },
      { id: "2", title: "Track 2", artist: "Artist", durationMs: 20000 },
    ]);
    expect(engine.getCurrentTrack()?.id).toBe("1");
    expect(engine.next()).toBe(true);
    expect(engine.getCurrentTrack()?.id).toBe("2");
    engine.setProgress(0);
    engine.previous();
    expect(engine.getCurrentTrack()?.id).toBe("1");
  });

  it("supports repeat off, all, and one modes", () => {
    const engine = new PlayerEngine();
    engine.playQueue([
      { id: "1", title: "Track 1", artist: "Artist", durationMs: 10000 },
      { id: "2", title: "Track 2", artist: "Artist", durationMs: 20000 },
    ]);
    expect(engine.getState().repeatMode).toBe("off");
    expect(engine.next(true)).toBe(true);
    expect(engine.next(true)).toBe(false);

    engine.cycleRepeatMode();
    expect(engine.getState().repeatMode).toBe("all");
    expect(engine.next(true)).toBe(true);
    expect(engine.getCurrentTrack()?.id).toBe("1");

    engine.cycleRepeatMode();
    expect(engine.getState().repeatMode).toBe("one");
    expect(engine.next(true)).toBe(true);
    expect(engine.getCurrentTrack()?.id).toBe("1");
  });
});
