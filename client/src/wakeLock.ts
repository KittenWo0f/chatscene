interface WakeLockSentinelLike {
  released: boolean;
  release(): Promise<void>;
  addEventListener(type: 'release', listener: () => void, options?: { once?: boolean }): void;
}

interface NavigatorWithWakeLock {
  wakeLock?: {
    request(type: 'screen'): Promise<WakeLockSentinelLike>;
  };
}

/**
 * Удерживает экран мобильных устройств активным через Screen Wake Lock API,
 * пока вкладка открыта и видима. Повторно запрашивает блокировку при возврате
 * фокуса/видимости или первом касании, если браузер потребовал жест.
 */
export function keepScreenAwake(): () => void {
  const nav = navigator as NavigatorWithWakeLock;
  if (!nav.wakeLock || typeof nav.wakeLock.request !== 'function') {
    return () => undefined;
  }

  let disposed = false;
  let acquiring = false;
  let sentinel: WakeLockSentinelLike | null = null;

  const release = (): void => {
    const current = sentinel;
    sentinel = null;
    if (current && !current.released) {
      void current.release().catch(() => undefined);
    }
  };

  const acquire = async (): Promise<void> => {
    if (disposed || acquiring || sentinel) return;
    if (document.visibilityState !== 'visible') return;
    acquiring = true;
    try {
      const next = await nav.wakeLock!.request('screen');
      if (disposed || document.visibilityState !== 'visible') {
        void next.release().catch(() => undefined);
        return;
      }
      sentinel = next;
      next.addEventListener(
        'release',
        () => {
          if (sentinel === next) sentinel = null;
        },
        { once: true },
      );
    } catch {
      /* Браузер мог запретить Wake Lock без жеста или в фоне */
    } finally {
      acquiring = false;
    }
  };

  const onVisible = (): void => {
    if (document.visibilityState === 'visible') {
      void acquire();
    } else {
      release();
    }
  };

  const onHide = (): void => {
    release();
  };

  const onGesture = (): void => {
    if (!sentinel && document.visibilityState === 'visible') {
      void acquire();
    }
  };

  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('pageshow', onVisible);
  window.addEventListener('focus', onVisible);
  window.addEventListener('pagehide', onHide);
  window.addEventListener('pointerdown', onGesture, { passive: true, capture: true });
  window.addEventListener('keydown', onGesture, { passive: true, capture: true });

  void acquire();

  return () => {
    disposed = true;
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('pageshow', onVisible);
    window.removeEventListener('focus', onVisible);
    window.removeEventListener('pagehide', onHide);
    window.removeEventListener('pointerdown', onGesture, { capture: true });
    window.removeEventListener('keydown', onGesture, { capture: true });
    release();
  };
}
