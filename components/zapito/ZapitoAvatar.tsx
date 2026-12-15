"use client";

import { useEffect, useRef } from "react";

import { useT } from "@/hooks/i18n/useT";
import { cn } from "@/lib/utils";

export const ZAPITO_AVATAR_INTERVAL_MS = 20_000;

export function ZapitoAvatar({
  size = "md",
  className,
}: {
  size?: "sm" | "md" | "lg";
  className?: string;
}) {
  const t = useT();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const prefersReducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (prefersReducedMotion) return;

    const clearTimer = () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const playOnce = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      try {
        video.currentTime = 0;
        const p = video.play();
        if (p && typeof p.catch === "function") {
          p.catch(() => {
            // Ignora bloqueio de autoplay se ocorrer antes da interação do usuário.
          });
        }
      } catch {
        // Ignora ambientes sem suporte completo a mídia (ex.: jsdom).
      }
    };

    const handleEnded = () => {
      clearTimer();
      timerRef.current = setTimeout(() => {
        playOnce();
      }, ZAPITO_AVATAR_INTERVAL_MS);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        clearTimer();
        try {
          video.pause();
        } catch {
          // noop
        }
      } else {
        playOnce();
      }
    };

    video.addEventListener("ended", handleEnded);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    playOnce();

    return () => {
      clearTimer();
      video.removeEventListener("ended", handleEnded);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, []);

  const sizeClass =
    size === "sm"
      ? "h-9 w-9"
      : size === "lg"
        ? "h-14 w-14"
        : "h-12 w-12";

  return (
    <span
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-primary/30 bg-background shadow-sm ring-2 ring-primary/15",
        sizeClass,
        className,
      )}
    >
      <video
        ref={videoRef}
        src="/zapito/avatar.webm"
        muted
        playsInline
        preload="metadata"
        aria-label={t("Avatar animado do Zapito")}
        className="h-full w-full object-cover"
      />
    </span>
  );
}
