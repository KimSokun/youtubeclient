import test from "node:test";
import assert from "node:assert/strict";
import {
  formatAcceleratorLabel,
  formatKeyEventToAccelerator,
  isSafeGlobalAccelerator,
  normalizeAccelerator,
  playbackCommandForShortcut,
} from "../src/shortcuts.ts";
import {
  hashSeed,
  hexToRgb,
  sampleSpectrumBand,
} from "../src/utils/visualizer-helpers.ts";
import {
  ARTWORK_STYLE_OPTIONS,
  TRANSLATE_LANGUAGES,
} from "../src/types/ipc.ts";
import {
  buildCoverFlowSlots,
  buildOrbitCarouselNodes,
  clampRubberBandDrag,
  computeCoverFlowPose,
  createWheelGestureState,
  findQueueCenter,
  resolvePointerSwipeTrackSwitch,
  resolveWheelTrackSwitch,
} from "../src/utils/artwork-gesture.ts";
import {
  areQueueItemsEqual,
  extractPolymerQueueEntries,
  extractQueueCoverUrlFromPolymer,
  isHiddenWithinQueue,
  type QueueElementLike,
} from "../src/utils/ytm-queue.ts";
import { buildTrackIdentity, didTrackIdentityChange } from "../src/ytm-bridge.ts";

test("TRANSLATE_LANGUAGES starts with Khmer and English for quick picker", () => {
  assert.ok(TRANSLATE_LANGUAGES.length >= 2);
  assert.equal(TRANSLATE_LANGUAGES[0]?.code, "km");
  assert.equal(TRANSLATE_LANGUAGES[0]?.primary, true);
  assert.equal(TRANSLATE_LANGUAGES[1]?.code, "en");
  assert.equal(TRANSLATE_LANGUAGES[1]?.primary, true);
});

test("normalizeAccelerator and formatAcceleratorLabel handle Space and arrows", () => {
  assert.equal(normalizeAccelerator("Control + ArrowRight"), "ctrl+arrowright");
  assert.equal(normalizeAccelerator("Spacebar"), "space");
  assert.equal(formatAcceleratorLabel("Ctrl+ArrowRight"), "Ctrl + →");
  assert.equal(formatAcceleratorLabel(""), "Unbound");
});

test("isSafeGlobalAccelerator matches Rust backend rules cleanly", () => {
  assert.equal(isSafeGlobalAccelerator(""), false);
  assert.equal(isSafeGlobalAccelerator("Space"), false);
  assert.equal(isSafeGlobalAccelerator("M"), false);
  assert.equal(isSafeGlobalAccelerator("Ctrl+"), false);
  assert.equal(isSafeGlobalAccelerator("Ctrl+Alt"), false);
  assert.equal(isSafeGlobalAccelerator("Ctrl+Shift+L"), true);
  assert.equal(isSafeGlobalAccelerator("MediaPlayPause"), true);
  assert.equal(isSafeGlobalAccelerator("F9"), true);
  assert.equal(isSafeGlobalAccelerator("Space+Ctrl+K"), true);
  assert.equal(isSafeGlobalAccelerator("Space+Super+K"), true);
});

test("formatKeyEventToAccelerator handles Khmer zero-width space and physical key codes", () => {
  const spaceEv = {
    key: "\u200B",
    code: "Space",
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
  } as KeyboardEvent;
  assert.equal(formatKeyEventToAccelerator(spaceEv), "Space");

  const nextEv = {
    key: "ArrowRight",
    code: "ArrowRight",
    ctrlKey: true,
    altKey: false,
    shiftKey: false,
    metaKey: false,
  } as KeyboardEvent;
  assert.equal(formatKeyEventToAccelerator(nextEv), "Ctrl+ArrowRight");
});

test("playbackCommandForShortcut maps all playback actions consistently", () => {
  assert.deepEqual(playbackCommandForShortcut("app_play_pause"), { action: "play_pause" });
  assert.deepEqual(playbackCommandForShortcut("app_volume_up"), { action: "adjust_volume", value: 0.05 });
  assert.deepEqual(playbackCommandForShortcut("app_volume_down"), { action: "adjust_volume", value: -0.05 });
  assert.deepEqual(playbackCommandForShortcut("app_seek_forward"), { action: "seek_relative_ms", value: 5000 });
  assert.equal(playbackCommandForShortcut("app_toggle_lyrics"), null);
});

test("visualizer helpers produce bounded RGB, deterministic seeds, and valid spectrum energy", () => {
  assert.deepEqual(hexToRgb("#38bdf8"), [56, 189, 248]);
  assert.deepEqual(hexToRgb("bad"), [244, 63, 94]);
  assert.equal(hashSeed("track-a"), hashSeed("track-a"));
  assert.notEqual(hashSeed("track-a"), hashSeed("track-b"));
  for (let i = 0; i < 32; i++) {
    const val = sampleSpectrumBand(i, 32, 12.5, hashSeed("demo"), 1);
    assert.ok(val >= 0.03 && val <= 1, `band ${i} out of bounds: ${val}`);
  }
});

test("track identity detection triggers fresh reset only on real song changes", () => {
  const trackA = buildTrackIdentity("  Replay ", "Iyaz ");
  const trackSameDiffCase = buildTrackIdentity("replay", "IYAZ");
  const trackB = buildTrackIdentity("Crush", "David Archuleta");

  assert.equal(trackA, "replay::iyaz");
  assert.equal(didTrackIdentityChange("", trackA), false);
  assert.equal(didTrackIdentityChange(trackA, trackSameDiffCase), false);
  assert.equal(didTrackIdentityChange(trackA, ""), false);
  assert.equal(didTrackIdentityChange(trackA, trackB), true);
});

test("ARTWORK_STYLE_OPTIONS exposes all 11 unique artwork styles including cover_flow and orbit_carousel", () => {
  assert.equal(ARTWORK_STYLE_OPTIONS.length, 11);
  const ids = new Set(ARTWORK_STYLE_OPTIONS.map((o) => o.id));
  assert.equal(ids.size, 11);
  for (const opt of ARTWORK_STYLE_OPTIONS) {
    assert.ok(opt.shortLabel.trim().length > 0);
    assert.ok(opt.name.trim().length > 0);
    assert.ok(opt.desc.trim().length > 0);
  }
  assert.ok(ids.has("cover_flow"));
  assert.ok(ids.has("orbit_carousel"));
  assert.ok(ids.has("vinyl_sleeve"));
  assert.ok(ids.has("glass_prism"));
  assert.ok(ids.has("polaroid_frame"));
  assert.ok(ids.has("cassette_deck"));
});

test("buildOrbitCarouselNodes separates all 5 pentagonal orbital cards in 3D depth and revolves on drag", () => {
  const queue = [
    { index: 0, title: "Track A", artist: "Artist", coverUrl: "u0", selected: false },
    { index: 1, title: "Track B", artist: "Artist", coverUrl: "u1", selected: false },
    { index: 2, title: "Track C", artist: "Artist", coverUrl: "u2", selected: true },
    { index: 3, title: "Track D", artist: "Artist", coverUrl: "u3", selected: false },
    { index: 4, title: "Track E", artist: "Artist", coverUrl: "u4", selected: false },
  ];
  const rest = buildOrbitCarouselNodes(queue, {
    title: "Track C",
    artist: "Artist",
    coverUrl: "hi-c",
  });
  assert.equal(rest.length, 5);
  const front = rest[0]!;
  const flankRight = rest[1]!;
  const rearRight = rest[2]!;
  assert.equal(front.title, "Track C");
  assert.equal(front.scale, 1);
  assert.equal(front.blurPx, 0);
  assert.equal(front.zIndex, 50);
  // Rear card must sit elevated above front and at a distinct X so it is never hidden behind flank
  assert.ok(rearRight.yPx < front.yPx);
  assert.notEqual(rearRight.xPercent, flankRight.xPercent);
  assert.ok(rearRight.blurPx > 0);
  assert.ok(rearRight.brightness < front.brightness);

  const dragged = buildOrbitCarouselNodes(
    queue,
    { title: "Track C", artist: "Artist", coverUrl: "hi-c" },
    72,
  );
  assert.notEqual(dragged[0]!.xPercent, 0);
});

test("findQueueCenter never guesses neighbors when the playing song is not identifiable", () => {
  const q = (title: string, selected = false, index = 0) => ({
    index,
    title,
    artist: "Manith",
    coverUrl: null,
    selected,
  });
  // Stale `selected` on old row must lose to the row matching the playing title
  const queue = [q("Old Song", true, 0), q("មិនល្អគ្រប់គ្រាន់", false, 1), q("Next One", false, 2)];
  assert.equal(findQueueCenter(queue, "  មិនល្អគ្រប់គ្រាន់ "), 1);
  // Unknown title + multiple selected rows => uncertain
  assert.equal(findQueueCenter([q("A", true), q("B", true)], "Zzz"), -1);
  // Unknown center => side wings stay empty instead of showing a wrong "next" song
  const slots = buildCoverFlowSlots([q("A"), q("B")], {
    title: "Zzz",
    artist: "",
    coverUrl: null,
  });
  assert.equal(slots.find((s) => s.offset === 1)?.queueIndex, null);
  assert.equal(slots.find((s) => s.offset === -1)?.queueIndex, null);
});

test("buildCoverFlowSlots centers active queue item with 2 tilted wings on each side", () => {
  const queue = [
    { index: 0, title: "Dawn FM", artist: "The Weeknd", coverUrl: "u0", selected: false },
    { index: 1, title: "Starboy", artist: "The Weeknd", coverUrl: "u1", selected: false },
    { index: 2, title: "After Hours", artist: "The Weeknd", coverUrl: "u2", selected: true },
    { index: 3, title: "Beauty Behind the Madness", artist: "The Weeknd", coverUrl: "u3", selected: false },
    { index: 4, title: "Kiss Land", artist: "The Weeknd", coverUrl: "u4", selected: false },
  ];
  const slots = buildCoverFlowSlots(queue, {
    title: "After Hours",
    artist: "The Weeknd",
    coverUrl: "hi-res-2",
  });
  assert.equal(slots.length, 5);
  assert.deepEqual(
    slots.map((s) => [s.offset, s.title, s.coverUrl]),
    [
      [-2, "Dawn FM", "u0"],
      [-1, "Starboy", "u1"],
      [0, "After Hours", "hi-res-2"],
      [1, "Beauty Behind the Madness", "u3"],
      [2, "Kiss Land", "u4"],
    ],
  );

  // Continuous Cover Flow 3D pose check: center prominent, symmetric flanks, smooth swivel on drag
  const c0 = computeCoverFlowPose(0);
  const cLeft = computeCoverFlowPose(-1);
  const cRight = computeCoverFlowPose(1);
  const cFar = computeCoverFlowPose(2);
  assert.equal(c0.scale, 1);
  assert.equal(c0.rotateYDeg, 0);
  assert.equal(c0.zIndex, 50);
  assert.equal(cLeft.xPercent, -cRight.xPercent);
  assert.equal(cLeft.rotateYDeg, -cRight.rotateYDeg);
  assert.ok(cFar.blurPx > 0 && cFar.brightness < cRight.brightness);
});

test("artwork gesture helpers resolve horizontal swipe and wheel switching with inertia cooldown", () => {
  assert.equal(resolvePointerSwipeTrackSwitch(-64, 5, 0.2), "next");
  assert.equal(resolvePointerSwipeTrackSwitch(64, -8, 0.2), "previous");
  assert.equal(resolvePointerSwipeTrackSwitch(-12, 4, 0.1), null);
  assert.equal(resolvePointerSwipeTrackSwitch(12, 48, 0.9), null);
  assert.equal(resolvePointerSwipeTrackSwitch(-28, 0, -0.7), "next");
  assert.equal(clampRubberBandDrag(150, 100), 114);
  assert.equal(clampRubberBandDrag(-150, 100), -114);

  const wheel = createWheelGestureState();
  // Pure vertical wheel must not skip songs
  assert.equal(resolveWheelTrackSwitch(wheel, 0, 60, false, 1000), null);
  // Horizontal scroll right (deltaX > 0) advances one track, then cooldown blocks momentum tail
  assert.equal(resolveWheelTrackSwitch(wheel, 45, 0, false, 1050), "next");
  assert.equal(resolveWheelTrackSwitch(wheel, 55, 0, false, 1120), null);
  // Shift + vertical wheel also scrolls horizontally after cooldown expires
  assert.equal(resolveWheelTrackSwitch(wheel, 0, -50, true, 1650), "previous");
});

test("isHiddenWithinQueue keeps live queue visible when outer YTM player page or tab is hidden", () => {
  const playerPage: QueueElementLike = { tagName: "YTMUSIC-PLAYER-PAGE", hidden: true };
  const tabRenderer: QueueElementLike = {
    tagName: "YTMUSIC-TAB-RENDERER",
    hidden: true,
    parentElement: playerPage,
  };
  const queueRoot: QueueElementLike = {
    tagName: "YTMUSIC-PLAYER-QUEUE",
    hidden: false,
    parentElement: tabRenderer,
  };
  const contents: QueueElementLike = {
    tagName: "DIV",
    hidden: false,
    parentElement: queueRoot,
  };
  const activeItem: QueueElementLike = {
    tagName: "YTMUSIC-PLAYER-QUEUE-ITEM",
    hidden: false,
    parentElement: contents,
  };
  const hiddenAutomix: QueueElementLike = {
    tagName: "DIV",
    hidden: true,
    parentElement: queueRoot,
  };
  const automixItem: QueueElementLike = {
    tagName: "YTMUSIC-PLAYER-QUEUE-ITEM",
    hidden: false,
    parentElement: hiddenAutomix,
  };
  const recycledItem: QueueElementLike = {
    tagName: "YTMUSIC-PLAYER-QUEUE-ITEM",
    hidden: true,
    parentElement: contents,
  };

  // Outer hidden page/tab must NEVER hide active queue items (prevents blank Cover Flow wings)
  assert.equal(isHiddenWithinQueue(activeItem, queueRoot), false);
  assert.equal(isHiddenWithinQueue(activeItem, null), false);
  // Inner hidden containers (#automix-contents[hidden]) and hidden items MUST stay filtered
  assert.equal(isHiddenWithinQueue(automixItem, queueRoot), true);
  assert.equal(isHiddenWithinQueue(recycledItem, queueRoot), true);
});

test("extractQueueCoverUrlFromPolymer and extractPolymerQueueEntries unwrap Song/Video wrappers", () => {
  const wrapped = {
    playlistPanelVideoWrapperRenderer: {
      primaryRenderer: {
        playlistPanelVideoRenderer: {
          title: { runs: [{ text: "BOP" }] },
          shortBylineText: { runs: [{ text: "DaBaby" }, { text: " • " }, { text: "KIRK" }] },
          lengthText: { simpleText: "2:40" },
          videoId: "28hYUZMufDg",
          selected: true,
          thumbnail: {
            thumbnails: [
              { url: "https://lh3.googleusercontent.com/abc=w60-h60-l90-rj" },
            ],
          },
        },
      },
    },
  };
  assert.equal(
    extractQueueCoverUrlFromPolymer(wrapped, 320),
    "https://lh3.googleusercontent.com/abc=w320-h320-l90-rj",
  );
  // Lazy placeholder thumbnail falls back to videoId hqdefault
  assert.equal(
    extractQueueCoverUrlFromPolymer(
      {
        videoId: "dQw4w9WgXcQ",
        thumbnail: { thumbnails: [{ url: "data:image/gif;base64,R0lGODlhAQABAAAAACw=" }] },
      },
      320,
    ),
    "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
  );

  const entries = extractPolymerQueueEntries([wrapped], 320);
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.title, "BOP");
  assert.equal(entries[0]?.artist, "DaBaby");
  assert.equal(entries[0]?.selected, true);
  assert.equal(areQueueItemsEqual(entries, [...entries]), true);

  // Suffix-safe unique fuzzy match in findQueueCenter
  assert.equal(
    findQueueCenter(
      [
        { index: 0, title: "INTRO", artist: "DaBaby", coverUrl: "u0", selected: false },
        { index: 1, title: "BOP", artist: "DaBaby", coverUrl: "u1", selected: false },
        { index: 2, title: "VIBES", artist: "DaBaby", coverUrl: "u2", selected: false },
      ],
      "BOP (Official Audio)",
    ),
    1,
  );
});

test("Cover Flow and Orbit 3D wrap circularly at startup (index 0) without duplicating center on small queues", () => {
  const five = [
    { index: 0, title: "Track 1", artist: "A", coverUrl: "u0", selected: true },
    { index: 1, title: "Track 2", artist: "A", coverUrl: "u1", selected: false },
    { index: 2, title: "Track 3", artist: "A", coverUrl: "u2", selected: false },
    { index: 3, title: "Track 4", artist: "A", coverUrl: "u3", selected: false },
    { index: 4, title: "Track 5", artist: "A", coverUrl: "u4", selected: false },
  ];
  const startupSlots = buildCoverFlowSlots(five, {
    title: "Track 1",
    artist: "A",
    coverUrl: "hi0",
  });
  assert.deepEqual(
    startupSlots.map((s) => [s.offset, s.queueIndex, s.title]),
    [
      [-2, 3, "Track 4"],
      [-1, 4, "Track 5"],
      [0, 0, "Track 1"],
      [1, 1, "Track 2"],
      [2, 2, "Track 3"],
    ],
  );

  const startupOrbit = buildOrbitCarouselNodes(five, {
    title: "Track 1",
    artist: "A",
    coverUrl: "hi0",
  });
  assert.equal(startupOrbit.find((n) => n.ringOffset === -1)?.queueIndex, 4);
  assert.equal(startupOrbit.find((n) => n.ringOffset === -2)?.queueIndex, 3);

  // Small 3-track queue: -1 wraps to Track 3, +1 goes to Track 2, outer ±2 stay empty (no duplicates)
  const three = five.slice(0, 3);
  const smallSlots = buildCoverFlowSlots(three, {
    title: "Track 1",
    artist: "A",
    coverUrl: "hi0",
  });
  assert.deepEqual(
    smallSlots.map((s) => [s.offset, s.queueIndex]),
    [
      [-2, null],
      [-1, 2],
      [0, 0],
      [1, 1],
      [2, null],
    ],
  );
});
