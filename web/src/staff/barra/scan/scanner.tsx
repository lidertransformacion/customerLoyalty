import { useEffect, useRef, useState } from "react";

import { Glass } from "../../../ui/glass";
import { Press } from "../../../ui/press";
import { barra } from "../../i18n/barra";
import { cameraProblemOf, detectIntervalMs, isCounterCode, type CameraProblem, type DetectorKind } from "../core/camera";
import { loadDetector } from "./detector";

export type CameraStatus =
  | { state: "starting" }
  | { state: "live"; kind: DetectorKind }
  | { state: "problem"; problem: CameraProblem };

type Props = {
  /** A member's code seen by the camera. Called every time it is seen: the page decides whether to post it. */
  onCode: (code: string) => void;
  onStatus?: (status: CameraStatus) => void;
  /** The caption over the picture. */
  caption: string;
  /** `tall` for the scanner of one person, `short` at the top of Buscar. */
  size?: "short" | "tall";
  /** While a code is being posted the camera keeps running but nothing more is read. */
  paused?: boolean;
  testId: string;
};

/**
 * The live camera of the counter. It runs only while it is on screen: the tracks stop when it
 * leaves and when the page goes to the background, and start again on return. Nothing it sees
 * is kept; only strings that start with `LBT1.` leave it.
 */
export function Scanner({ onCode, onStatus, caption, size = "short", paused = false, testId }: Props) {
  const video = useRef<HTMLVideoElement>(null);
  const [status, setStatus] = useState<CameraStatus>({ state: "starting" });
  const [attempt, setAttempt] = useState(0);
  const onCodeRef = useRef(onCode);
  const onStatusRef = useRef(onStatus);
  const pausedRef = useRef(paused);
  onCodeRef.current = onCode;
  onStatusRef.current = onStatus;
  pausedRef.current = paused;

  useEffect(() => {
    let generation = 0;
    let stream: MediaStream | null = null;
    let timer: number | undefined;

    const report = (next: CameraStatus) => {
      setStatus(next);
      onStatusRef.current?.(next);
    };

    const stop = () => {
      generation += 1;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = undefined;
      stream?.getTracks().forEach((track) => track.stop());
      stream = null;
      if (video.current) video.current.srcObject = null;
    };

    const start = async () => {
      stop();
      const mine = generation;
      report({ state: "starting" });
      const media = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
      if (!media || typeof media.getUserMedia !== "function") {
        report({ state: "problem", problem: "missing" });
        return;
      }
      let opened: MediaStream;
      try {
        opened = await media.getUserMedia({ video: { facingMode: "environment" }, audio: false });
      } catch (error) {
        if (mine === generation) report({ state: "problem", problem: cameraProblemOf(error) });
        return;
      }
      if (mine !== generation) {
        opened.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = opened;
      const element = video.current;
      if (!element) return;
      element.srcObject = opened;
      try {
        await element.play();
      } catch {
        /* autoplay of a muted inline video is allowed; a refusal here only delays the first frame */
      }
      let detector;
      try {
        detector = await loadDetector();
      } catch {
        if (mine === generation) report({ state: "problem", problem: "failed" });
        return;
      }
      if (mine !== generation) return;
      report({ state: "live", kind: detector.kind });

      const tick = async () => {
        if (mine !== generation) return;
        const frame = video.current;
        if (!pausedRef.current && frame && frame.readyState >= 2) {
          try {
            const values = await detector.detect(frame);
            if (mine !== generation) return;
            const code = values.map((value) => value.trim()).find(isCounterCode);
            if (code) onCodeRef.current(code);
          } catch {
            /* a frame that cannot be read is skipped */
          }
        }
        if (mine === generation) timer = window.setTimeout(tick, detectIntervalMs(detector.kind));
      };
      void tick();
    };

    const onVisibility = () => {
      if (document.visibilityState === "hidden") stop();
      else void start();
    };

    void start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      stop();
    };
  }, [attempt]);

  const copy = barra.camera;
  const problem = status.state === "problem" ? status.problem : null;

  return (
    <Glass className={`barra-camera ${size}`} data-testid={testId} data-camera={status.state} data-reader={status.state === "live" ? status.kind : undefined}>
      <video ref={video} className="barra-video" playsInline muted autoPlay aria-hidden="true" />
      {problem ? (
        <div className="barra-camera-problem" role="status" data-testid={`${testId}-problem`} data-problem={problem}>
          <p className="barra-camera-problem-title">{copy[problem]}</p>
          <p className="barra-camera-problem-line">{copy.fallback}</p>
          <p className="barra-camera-problem-line">{copy.usb}</p>
          <Press type="button" quiet className="staff-chip barra-camera-retry" onClick={() => setAttempt((value) => value + 1)} data-testid={`${testId}-retry`}>
            {copy.retry}
          </Press>
        </div>
      ) : (
        <>
          <div className="barra-finder" aria-hidden="true">
            <span />
            <span />
            <span />
            <span />
          </div>
          <div className="barra-camera-caption" data-testid={`${testId}-caption`}>
            {status.state === "starting" ? copy.starting : caption}
          </div>
        </>
      )}
    </Glass>
  );
}
