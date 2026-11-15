import { useEffect, useRef, useState } from "react";
import { AVATAR_IDLE_IMAGE } from "../lib/avatarChat";

/**
 * Dual-slot muted video under one continuous master TTS wav.
 *
 * queue items: { url, chunkStart, chunkDuration?, chunkIndex? }
 * Playback waits until two chunks are buffered (or stream ends with one)
 * so GFPGAN's ~1:1 render pace rarely starves the client mid-sentence.
 * Master audio never pauses for a late chunk -- the last frame freezes
 * until the next mp4 arrives, then video seeks to audio.currentTime.
 * Slot swaps are hard cuts (no opacity fade) so the idle photo never
 * flashes between chunks.
 */
const AvatarTalker = ({
  queue = [],
  audioUrl = null,
  streamDone = true,
  speaking,
  size = "h-36 w-36 sm:h-48 sm:w-48 md:h-56 md:w-56",
  minBufferChunks = 2,
}) => {
  const slotRefs = [useRef(null), useRef(null)];
  const audioRef = useRef(null);
  const loadedUrls = useRef([null, null]);
  const prerolled = useRef([false, false]);
  const masterAudioStarted = useRef(false);
  const playbackComplete = useRef(false);

  const [frontSlot, setFrontSlot] = useState(0);
  const [playIndex, setPlayIndex] = useState(-1);
  const [showVideo, setShowVideo] = useState(false);
  const [waiting, setWaiting] = useState(false);

  const frontSlotRef = useRef(frontSlot);
  const playIndexRef = useRef(playIndex);
  const queueRef = useRef(queue);
  const streamDoneRef = useRef(streamDone);
  const audioUrlRef = useRef(audioUrl);
  const showVideoRef = useRef(showVideo);
  const waitingRef = useRef(waiting);
  const prevAudioUrlRef = useRef(null);
  frontSlotRef.current = frontSlot;
  playIndexRef.current = playIndex;
  queueRef.current = queue;
  streamDoneRef.current = streamDone;
  audioUrlRef.current = audioUrl;
  showVideoRef.current = showVideo;
  waitingRef.current = waiting;

  const useMasterAudio = Boolean(audioUrl);
  const OVERLAP_SECONDS = 0.08;

  const debugEnabled =
    typeof window !== "undefined" &&
    window.localStorage?.getItem("avatarDebug") === "1";

  const chunkUrl = (item) => (typeof item === "string" ? item : item?.url);

  const chunkStartFor = (index, items = queueRef.current) => {
    const item = items[index];
    if (item && typeof item === "object" && Number.isFinite(item.chunkStart)) {
      return item.chunkStart;
    }
    return 0;
  };

  const findChunkIndexForTime = (time, items) => {
    if (!items.length) return -1;
    let best = 0;
    for (let i = 0; i < items.length; i += 1) {
      if (chunkStartFor(i, items) <= time + 0.02) best = i;
      else break;
    }
    return best;
  };

  const syncVideoToMasterAudio = (video, index) => {
    const audio = audioRef.current;
    if (!audio || !audioUrlRef.current || !video) return;
    const local = audio.currentTime - chunkStartFor(index);
    if (!Number.isFinite(local)) return;
    const clamped = Math.max(0, local);
    if (Math.abs(video.currentTime - clamped) > 0.05) {
      try {
        video.currentTime = clamped;
      } catch {
        // Ignore seek before metadata is ready.
      }
    }
  };

  const stopMasterAudio = () => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.pause();
    audio.removeAttribute("src");
    delete audio.dataset.loadedUrl;
    audio.load();
    masterAudioStarted.current = false;
  };

  const finishPlayback = () => {
    playbackComplete.current = true;
    slotRefs[0].current?.pause();
    slotRefs[1].current?.pause();
    stopMasterAudio();
    setShowVideo(false);
    setPlayIndex(-1);
    setWaiting(false);
  };

  const canStartPlayback = (items, done) => {
    if (playbackComplete.current || items.length === 0) return false;
    if (items.length >= minBufferChunks) return true;
    return done && items.length >= 1;
  };

  // Advance to a new answer's stream as soon as its audioUrl arrives.
  // Keyed on audioUrl (not queue.length) because the smooth cross-answer
  // handoff in PortfolioChatPanel replaces queue/audioUrl together while
  // the previous answer may still be mid-playback -- queue never passes
  // through [], so a reset keyed on queue.length===0 would never fire,
  // leaving playIndex/frontSlot pointing at positions in the now-replaced
  // old array and the new chunks silently never shown.
  //
  // If something was already visibly playing, hard-cut straight to the
  // new stream's first chunk in the *hidden* slot -- mirrors the
  // crossfade-less handoff already used between chunks of the same answer
  // (handleEnded below) so there's no idle-photo flash between answers.
  // Only a genuinely fresh start (nothing visible yet) goes through the
  // idle-photo path, via the buffering effect further down.
  useEffect(() => {
    const audio = audioRef.current;
    const hadPrevious = prevAudioUrlRef.current !== null;
    const isNewStream = Boolean(audioUrl) && audioUrl !== prevAudioUrlRef.current;
    prevAudioUrlRef.current = audioUrl;

    if (!audio) return;

    // Parent cleared the stream (new question submitted) -- go straight
    // back to the idle photo. Stopping audio alone used to leave the last
    // decoded video frame frozen on screen for the whole RAG wait.
    if (!audioUrl) {
      finishPlayback();
      loadedUrls.current = [null, null];
      prerolled.current = [false, false];
      return;
    }
    if (!isNewStream) return;

    audio.dataset.loadedUrl = audioUrl;
    audio.src = audioUrl;

    const firstChunk = queueRef.current[0];
    const url = firstChunk ? chunkUrl(firstChunk) : null;

    if (hadPrevious && showVideoRef.current && url) {
      const oldFrontSlot = frontSlotRef.current;
      const backSlot = 1 - oldFrontSlot;
      const back = slotRefs[backSlot].current;

      slotRefs[oldFrontSlot].current?.pause();

      if (back) {
        back.muted = true;
        back.src = url;
        back.currentTime = 0;
        back.play().catch(() => {});
        loadedUrls.current[backSlot] = url;
      }

      masterAudioStarted.current = true;
      audio.currentTime = 0;
      audio.play().catch(() => {});

      playbackComplete.current = false;
      prerolled.current = [false, false];
      setFrontSlot(backSlot);
      setPlayIndex(0);
      setWaiting(false);
      setShowVideo(true);
    } else {
      audio.load();
      masterAudioStarted.current = false;
      slotRefs[0].current?.pause();
      slotRefs[1].current?.pause();
      playbackComplete.current = false;
      setPlayIndex(-1);
      setFrontSlot(0);
      setWaiting(false);
      setShowVideo(false);
      loadedUrls.current = [null, null];
      prerolled.current = [false, false];
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioUrl]);

  // Start once buffered; when waiting, jump to the chunk that matches the
  // still-running master audio clock (audio is never paused for waits).
  // audioUrl is a dependency too: back-to-back answers often swap in the
  // same chunk count, so queue.length alone would not re-fire after the
  // audioUrl effect resets playIndex to -1, leaving the new clip buffered
  // but never started.
  useEffect(() => {
    if (playbackComplete.current) return;

    if (playIndex === -1 && canStartPlayback(queue, streamDone)) {
      setPlayIndex(0);
      setShowVideo(true);
      setWaiting(false);
      return;
    }

    if (waiting && queue.length > 0) {
      const audio = audioRef.current;
      const time = audio?.currentTime ?? chunkStartFor(playIndex);
      const target = findChunkIndexForTime(time, queue);
      if (target > playIndex || (target === playIndex && playIndex + 1 < queue.length)) {
        const next = Math.max(target, playIndex + 1);
        if (next < queue.length) {
          setFrontSlot((s) => 1 - s);
          setPlayIndex(next);
          setWaiting(false);
        }
      }
    }
  }, [queue.length, playIndex, waiting, streamDone, minBufferChunks, audioUrl]);

  // If the stream ends while we're holding the last frame and master audio
  // already finished (or never started), tear down -- otherwise waiting can
  // stick after panel finally flips streamDone.
  useEffect(() => {
    if (!waiting || !streamDone || playbackComplete.current) return;
    const audio = audioRef.current;
    if (!useMasterAudio || !audio || audio.ended || audio.paused) {
      finishPlayback();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, streamDone, useMasterAudio]);

  // Watchdog: while frozen on the last frame ("waiting"), keep re-checking
  // for a chance to resume on a timer instead of relying solely on the
  // prop-change-triggered effects above. Those only re-run when one of
  // their listed dependencies changes value -- if a resume opportunity
  // appears without tripping one of those (or if streamDone flips true
  // before audio has actually reached its end, so the one-shot check
  // above misses its only chance), there's nothing left to ever retry and
  // the avatar freezes until a new question resets everything. This
  // re-evaluates the same two conditions on a fixed cadence instead, so a
  // missed check gets a retry a few hundred ms later rather than never.
  useEffect(() => {
    if (!waiting) return;

    const tick = () => {
      // Re-check on every tick, not just once at effect-setup time: a
      // cross-answer swap (see the audioUrl effect above) can set
      // waiting back to false and reset playIndex/frontSlot/queue for the
      // *new* stream while this interval is still armed from the *old*
      // stream's frozen state. Without this, a tick firing in that narrow
      // window before cleanup runs would compute a target against the old
      // queue and overwrite playIndex/frontSlot with a value that may be
      // out of bounds for the new (often shorter) queue -- and since
      // waiting is already false by then, nothing would ever notice or
      // fix it again.
      if (!waitingRef.current || playbackComplete.current) return;

      const audio = audioRef.current;
      const masterNow = Boolean(audioUrlRef.current);

      if (streamDoneRef.current && (!masterNow || !audio || audio.ended || audio.paused)) {
        finishPlayback();
        return;
      }

      const queueNow = queueRef.current;
      if (queueNow.length === 0) return;
      const playIndexNow = playIndexRef.current;
      const time = audio?.currentTime ?? chunkStartFor(playIndexNow, queueNow);
      const target = findChunkIndexForTime(time, queueNow);
      if (
        target > playIndexNow ||
        (target === playIndexNow && playIndexNow + 1 < queueNow.length)
      ) {
        const next = Math.max(target, playIndexNow + 1);
        if (next < queueNow.length) {
          setFrontSlot((s) => 1 - s);
          setPlayIndex(next);
          setWaiting(false);
        }
      }
    };

    const id = window.setInterval(tick, 400);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting]);

  // Drive the front slot for the current playIndex.
  useEffect(() => {
    if (playIndex === -1 || playIndex >= queue.length) return;
    const item = queue[playIndex];
    const url = chunkUrl(item);
    if (!url) return;

    const front = slotRefs[frontSlot].current;
    if (!front) return;

    if (loadedUrls.current[frontSlot] !== url) {
      front.src = url;
      loadedUrls.current[frontSlot] = url;
    }
    front.muted = useMasterAudio;

    if (front.paused) {
      front.play().catch(() => {});
    }

    if (useMasterAudio) {
      syncVideoToMasterAudio(front, playIndex);
      const audio = audioRef.current;
      if (audio && !masterAudioStarted.current) {
        masterAudioStarted.current = true;
        audio.currentTime = chunkStartFor(playIndex);
        audio.play().catch(() => {});
        if (debugEnabled) {
          console.log("[avatar-audio] start", audioUrl?.split("/").pop());
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playIndex, frontSlot, useMasterAudio]);

  // Preload next chunk into the hidden slot.
  useEffect(() => {
    const nextIndex = playIndex + 1;
    if (nextIndex >= queue.length) return;
    const url = chunkUrl(queue[nextIndex]);
    if (!url) return;
    const backSlot = 1 - frontSlot;
    const back = slotRefs[backSlot].current;
    if (!back) return;
    if (loadedUrls.current[backSlot] !== url) {
      back.pause();
      back.muted = true;
      back.src = url;
      loadedUrls.current[backSlot] = url;
      prerolled.current[backSlot] = false;
      back.load();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playIndex, frontSlot, queue.length]);

  const handleTimeUpdate = (event) => {
    const front = event.target;
    if (!front.duration || Number.isNaN(front.duration)) return;
    if (front.duration - front.currentTime > OVERLAP_SECONDS) return;

    const currentFront = frontSlotRef.current;
    const currentIndex = playIndexRef.current;
    const currentQueue = queueRef.current;
    const backSlot = 1 - currentFront;
    if (prerolled.current[backSlot]) return;

    const expectedUrl = chunkUrl(currentQueue[currentIndex + 1]);
    if (!expectedUrl) return;
    if (loadedUrls.current[backSlot] !== expectedUrl) return;

    const back = slotRefs[backSlot].current;
    if (!back) return;

    prerolled.current[backSlot] = true;
    back.muted = true;
    if (back.currentTime > 0.01) back.currentTime = 0;
    back.play().catch(() => {
      prerolled.current[backSlot] = false;
    });
  };

  const handleEnded = () => {
    const currentFront = frontSlotRef.current;
    const currentIndex = playIndexRef.current;
    const currentQueue = queueRef.current;
    const master = Boolean(audioUrlRef.current);

    const outgoingSlot = currentFront;
    // Keep the last decoded frame visible while waiting -- do not hide video.
    slotRefs[outgoingSlot].current?.pause();
    prerolled.current[outgoingSlot] = false;

    const nextIndex = currentIndex + 1;
    if (nextIndex < currentQueue.length) {
      const incomingSlot = 1 - currentFront;
      const incoming = slotRefs[incomingSlot].current;
      const expectedUrl = chunkUrl(currentQueue[nextIndex]);

      if (incoming) {
        const overlapReady =
          prerolled.current[incomingSlot] &&
          loadedUrls.current[incomingSlot] === expectedUrl &&
          !incoming.paused;

        incoming.muted = master;

        if (!overlapReady) {
          incoming.pause();
          incoming.currentTime = 0;
        }

        if (master) {
          syncVideoToMasterAudio(incoming, nextIndex);
          if (incoming.paused) incoming.play().catch(() => {});
        } else {
          incoming.muted = false;
          if (incoming.paused) incoming.play().catch(() => {});
        }

        if (debugEnabled) {
          console.log(
            "[avatar-handoff]",
            expectedUrl?.split("/").pop(),
            overlapReady ? "overlap" : "cold-fallback",
            master ? "master-audio" : "chunk-audio",
          );
        }
      }
      setFrontSlot(incomingSlot);
      setPlayIndex(nextIndex);
    } else if (!streamDoneRef.current) {
      // Hold last frame; master audio keeps playing (no pause).
      setWaiting(true);
    } else if (master) {
      // Video caught the end before audio -- keep last frame until wav ends.
      setWaiting(true);
    } else {
      finishPlayback();
    }
  };

  const handleAudioEnded = () => {
    finishPlayback();
  };

  return (
    <div
      className={`relative ${size} shrink-0 overflow-hidden rounded-full border-2 bg-black/30 ${
        (speaking || waiting) && !showVideo ? "border-accent animate-pulse" : "border-white/10"
      }`}
    >
      <audio ref={audioRef} preload="auto" onEnded={handleAudioEnded} />
      <img
        src={AVATAR_IDLE_IMAGE}
        alt="Assistant avatar"
        className={`h-full w-full object-cover ${
          showVideo ? "opacity-0" : "opacity-100"
        }`}
      />
      {[0, 1].map((slot) => (
        <video
          key={slot}
          ref={slotRefs[slot]}
          style={{ willChange: "opacity" }}
          className={`absolute inset-0 h-full w-full object-cover ${
            showVideo && slot === frontSlot ? "opacity-100" : "opacity-0"
          }`}
          onEnded={slot === frontSlot ? handleEnded : undefined}
          onTimeUpdate={slot === frontSlot ? handleTimeUpdate : undefined}
          onError={
            slot === frontSlot
              ? () => {
                  // Stay on last good frame if possible; never flash idle mid-stream.
                  if (streamDoneRef.current && !audioRef.current) {
                    setShowVideo(false);
                  }
                }
              : undefined
          }
          playsInline
          muted={useMasterAudio}
        />
      ))}
      {((speaking && !showVideo) || waiting) && (
        <span className="absolute bottom-1 right-1 h-3 w-3 rounded-full bg-accent animate-pulse" />
      )}
    </div>
  );
};

export default AvatarTalker;
