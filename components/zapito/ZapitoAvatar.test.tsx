// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render } from "@testing-library/react";

import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

import { ZAPITO_AVATAR_INTERVAL_MS, ZapitoAvatar } from "./ZapitoAvatar";

describe("ZapitoAvatar", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(HTMLMediaElement.prototype, "play", {
      configurable: true,
      value: vi.fn().mockResolvedValue(undefined),
    });
    Object.defineProperty(HTMLMediaElement.prototype, "pause", {
      configurable: true,
      value: vi.fn(),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("renderiza vídeo /zapito/avatar.webm sem loop contínuo e reinicia 20s após terminar", () => {
    const { container } = render(
      <IdiomaProvider locale="pt-BR">
        <ZapitoAvatar />
      </IdiomaProvider>,
    );

    const video = container.querySelector("video") as HTMLVideoElement | null;
    expect(video).not.toBeNull();
    expect(video?.getAttribute("src")).toBe("/zapito/avatar.webm");
    expect(video?.hasAttribute("loop")).toBe(false);

    const playSpy = vi.spyOn(video!, "play");
    expect(playSpy).toHaveBeenCalledTimes(1);
    playSpy.mockClear();

    fireEvent(video!, new Event("ended"));
    vi.advanceTimersByTime(ZAPITO_AVATAR_INTERVAL_MS - 1);
    expect(playSpy).toHaveBeenCalledTimes(0);

    vi.advanceTimersByTime(1);
    expect(playSpy).toHaveBeenCalledTimes(1);
  });
});
